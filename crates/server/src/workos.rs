use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

use axum::extract::rejection::{FormRejection, QueryRejection};
use axum::extract::{Query, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::middleware;
use axum::response::{IntoResponse, Redirect, Response};
use axum::routing::{get, post};
use axum::{Extension, Form, Json, Router};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use constant_time_eq::constant_time_eq;
use hmac::{Hmac, KeyInit as _, Mac as _};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::task::spawn_blocking;
use url::Url;

use crate::accounts::{Collection, User};
use crate::https_agent;
use crate::origin::{Origin, single};
use crate::sessions::{Holder, Sessions, now};
use crate::storage::{SignUpMethod, SignedUp, Storage};

const LOCAL_COOKIE: &str = "zobrist_session";
// Browsers accept this prefix only on a Secure cookie for Path=/ without a Domain.
const HOST_COOKIE: &str = "__Host-zobrist_session";
pub(super) const NONCE: &str = "x-zobrist-session";

const ATTEMPT_SECONDS: u64 = 600;
const USED_ATTEMPT_LIMIT: usize = 1024;
// Every account keeps its name in memory, and WorkOS states no limit.
const NAME_CHARS: usize = 200;

pub(super) struct WorkOs {
    client_id: String,
    collections: Vec<Collection>,
    origin: Origin,
    storage: Storage,
    attempts: Hmac<Sha256>,
    /// The states of the attempts that came back last, so that each works once.
    used_attempts: Mutex<VecDeque<String>>,
    sessions: Sessions,
}

#[derive(Clone, Copy)]
pub(super) enum Method {
    Google,
    /// The page of `WorkOS` that asks for an email address. It can offer Google too.
    Email,
}

impl Method {
    fn provider(self) -> &'static str {
        match self {
            Self::Google => "GoogleOAuth",
            Self::Email => "authkit",
        }
    }

    fn accepts(self, method: &str, profile: &Profile) -> bool {
        profile.email_verified
            && match self {
                Self::Google => method == "GoogleOAuth",
                Self::Email => matches!(method, "Password" | "MagicAuth" | "GoogleOAuth"),
            }
    }
}

impl WorkOs {
    pub(super) fn new(
        client_id: String,
        collections: Vec<Collection>,
        origin: Origin,
        storage: Storage,
    ) -> Result<Self, String> {
        let mut key = [0; 32];
        getrandom::fill(&mut key).map_err(|_| "Cannot create a sign-in key.")?;
        Ok(Self {
            attempts: Hmac::new_from_slice(&key).map_err(|_| "Cannot create a sign-in key.")?,
            sessions: Sessions::open(client_id.clone(), storage.clone())
                .map_err(|error| format!("Cannot read the sessions: {error}"))?,
            client_id,
            collections,
            origin,
            storage,
            used_attempts: Mutex::default(),
        })
    }

    pub(super) fn identify(&self, headers: &HeaderMap) -> Option<User> {
        if !self.origin.matches_host(headers) {
            return None;
        }
        let (token, holder) = self.session(headers)?;
        (single(headers, NONCE)? == nonce(token)).then(|| User {
            id: holder.account,
            collections: self.collections.clone(),
        })
    }

    fn session<'headers>(&self, headers: &'headers HeaderMap) -> Option<(&'headers str, Holder)> {
        let token = self.cookie(headers)?;
        Some((token, self.sessions.find(token)?))
    }

    fn cookie_name(&self) -> &'static str {
        match self.origin {
            Origin::Local => LOCAL_COOKIE,
            Origin::Https(_) => HOST_COOKIE,
        }
    }

    fn cookie<'headers>(&self, headers: &'headers HeaderMap) -> Option<&'headers str> {
        let expected = self.cookie_name();
        let mut cookies = headers
            .get_all(header::COOKIE)
            .iter()
            .filter_map(|value| value.to_str().ok())
            .flat_map(|line| line.split(';'))
            .filter_map(|pair| pair.trim().split_once('='))
            .filter_map(|(name, value)| (name == expected).then_some(value));
        let value = cookies.next()?;
        cookies.next().is_none().then_some(value)
    }

    /// The browser alone carries a sign-in under way, as a random number, the time it ends
    /// and its provider. Everything secret about it derives from those and a key that only this
    /// process knows.
    fn attempt_secret(&self, purpose: &str, attempt: &str) -> String {
        let mut code = self.attempts.clone();
        code.update(format!("{purpose}.{attempt}").as_bytes());
        URL_SAFE_NO_PAD.encode(code.finalize().into_bytes())
    }

    /// Accepts each attempt once. The state that comes back proves that it began here.
    pub(super) fn use_attempt(&self, attempt: &str, now: u64) -> Result<(Method, String), Failure> {
        let mut parts = attempt.split('.');
        let (Some(_), Some(expires), Some(provider), None) =
            (parts.next(), parts.next(), parts.next(), parts.next())
        else {
            return Err(Failure::Failed);
        };
        let method = [Method::Google, Method::Email]
            .into_iter()
            .find(|method| method.provider() == provider)
            .ok_or(Failure::Failed)?;
        if expires.parse::<u64>().map_err(|_| Failure::Failed)? <= now {
            return Err(Failure::Failed);
        }
        let state = self.attempt_secret("state", attempt);
        let mut used = self.used_attempts.lock().map_err(|_| Failure::Failed)?;
        if used.contains(&state) {
            return Err(Failure::Failed);
        }
        if used.len() >= USED_ATTEMPT_LIMIT {
            used.pop_front();
        }
        used.push_back(state.clone());
        Ok((method, state))
    }
}

/// The page sends this value with each request, so a tab left open from an earlier session
/// cannot act for the current one. It reveals nothing about the token in the cookie.
fn nonce(token: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(format!("nonce.{token}")))
}

fn random() -> Result<String, Failure> {
    let mut bytes = [0; 32];
    getrandom::fill(&mut bytes).map_err(|_| Failure::Failed)?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

pub(super) enum Failure {
    Cancelled,
    Denied,
    Failed,
    /// The session goes on.
    SignOut,
}

impl IntoResponse for Failure {
    fn into_response(self) -> Response {
        Redirect::to(match self {
            Self::Cancelled => "/?login=cancelled",
            Self::Denied => "/?login=denied",
            Self::Failed => "/?login=failed",
            Self::SignOut => "/?login=sign-out-failed",
        })
        .into_response()
    }
}

pub(super) type Exchange = fn(&Value) -> Result<Vec<u8>, Failure>;

pub(super) fn routes(
    workos: Option<Arc<WorkOs>>,
    port: u16,
    exchange: Exchange,
) -> Result<Router, &'static str> {
    let routes = if let Some(workos) = workos {
        let routes = Router::new()
            .route("/auth/session", get(session))
            .route("/auth/google", post(start).layer(Extension(Method::Google)))
            .route("/auth/email", post(start).layer(Extension(Method::Email)))
            .route("/auth/callback", get(callback).layer(Extension(exchange)))
            .route("/auth/logout", post(logout))
            .with_state(workos.clone());
        if matches!(workos.origin, Origin::Local) {
            if port != 8134 {
                return Err("WorkOS sign-in requires port 8134.");
            }
            workos.origin.protect(routes)
        } else {
            routes
        }
    } else {
        Router::new().route(
            "/auth/session",
            get(|| async { Json(json!({"google":false, "nonce":null, "expiresAt":null})) }),
        )
    };
    Ok(
        routes.layer(middleware::map_response(|mut response: Response| async {
            response
                .headers_mut()
                .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
            response.headers_mut().insert(
                header::REFERRER_POLICY,
                HeaderValue::from_static("no-referrer"),
            );
            response
        })),
    )
}

async fn session(State(workos): State<Arc<WorkOs>>, headers: HeaderMap) -> Json<Value> {
    let session = workos.session(&headers);
    Json(json!({
        "google": true,
        "nonce": session.as_ref().map(|(token, _)| nonce(token)),
        "expiresAt": session.as_ref().map(|(_, holder)| holder.expires),
    }))
}

impl WorkOs {
    fn redirect(&self, url: &str, id: &str, lifetime: u64) -> Response {
        let mut cookie = format!(
            "{}={id}; Path=/; HttpOnly; SameSite=Lax; Max-Age={lifetime}",
            self.cookie_name()
        );
        if matches!(self.origin, Origin::Https(_)) {
            cookie.push_str("; Secure");
        }
        ([(header::SET_COOKIE, cookie)], Redirect::to(url)).into_response()
    }
}

async fn start(
    State(workos): State<Arc<WorkOs>>,
    Extension(method): Extension<Method>,
    headers: HeaderMap,
) -> Result<Response, Failure> {
    if workos.session(&headers).is_some() {
        return Err(Failure::Failed);
    }
    let attempt = format!(
        "{}.{}.{}",
        random()?,
        now().as_secs() + ATTEMPT_SECONDS,
        method.provider()
    );
    let state = workos.attempt_secret("state", &attempt);
    let verifier = workos.attempt_secret("verifier", &attempt);
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let mut url = Url::parse("https://api.workos.com/user_management/authorize")
        .map_err(|_| Failure::Failed)?;
    url.query_pairs_mut().extend_pairs([
        ("client_id", workos.client_id.as_str()),
        (
            "redirect_uri",
            &format!("{}/auth/callback", workos.origin.as_str()),
        ),
        ("response_type", "code"),
        ("provider", method.provider()),
        ("state", &state),
        ("code_challenge", &challenge),
        ("code_challenge_method", "S256"),
    ]);
    Ok(workos.redirect(url.as_str(), &attempt, ATTEMPT_SECONDS))
}

#[derive(Deserialize)]
struct Callback {
    state: String,
    code: Option<String>,
    error: Option<String>,
}

async fn callback(
    State(workos): State<Arc<WorkOs>>,
    Extension(exchange): Extension<Exchange>,
    headers: HeaderMap,
    query: Result<Query<Callback>, QueryRejection>,
) -> Result<Response, Failure> {
    let attempt = workos.cookie(&headers).ok_or(Failure::Failed)?;
    let (method, state) = workos.use_attempt(attempt, now().as_secs())?;
    let Query(query) = query.map_err(|_| Failure::Failed)?;
    if !constant_time_eq(query.state.as_bytes(), state.as_bytes()) {
        return Err(Failure::Failed);
    }
    let code = match (query.code, query.error.as_deref()) {
        (Some(code), None) if !code.is_empty() => code,
        (None, Some("access_denied")) => return Err(Failure::Cancelled),
        (None, Some(_)) => return Err(Failure::Denied),
        _ => return Err(Failure::Failed),
    };
    let request = json!({
        "client_id":workos.client_id,
        "grant_type":"authorization_code",
        "code":code,
        "code_verifier":workos.attempt_secret("verifier", attempt),
    });
    let service = workos.clone();
    let token = spawn_blocking(move || service.sign_in(method, &exchange(&request)?))
        .await
        .map_err(|_| Failure::Failed)??;
    let holder = workos.sessions.find(&token).ok_or(Failure::Failed)?;
    let lifetime = holder.expires.saturating_sub(now().as_secs());
    Ok(workos.redirect("/", &token, lifetime))
}

pub(super) fn exchange(request: &Value) -> Result<Vec<u8>, Failure> {
    let mut response = https_agent()
        .post("https://api.workos.com/user_management/authenticate")
        .header("Content-Type", "application/json")
        .send(request.to_string().as_bytes())
        .map_err(|_| Failure::Failed)?;
    if response.status().is_client_error() {
        return Err(Failure::Denied);
    }
    if response.status() != StatusCode::OK {
        return Err(Failure::Failed);
    }
    response
        .body_mut()
        .with_config()
        .limit(256 * 1024)
        .read_to_vec()
        .map_err(|_| Failure::Failed)
}

#[derive(Deserialize)]
struct AuthenticationResponse {
    user: Profile,
    access_token: String,
    authentication_method: Option<String>,
    impersonator: Option<serde::de::IgnoredAny>,
}

#[derive(Deserialize)]
struct Profile {
    id: String,
    email: String,
    #[serde(default)]
    email_verified: bool,
    first_name: Option<String>,
    last_name: Option<String>,
}

#[derive(Deserialize)]
struct Claims {
    client_id: String,
    sub: String,
    sid: String,
    exp: u64,
}

impl WorkOs {
    /// Starts a session for whoever `WorkOS` identified and returns its token.
    fn sign_in(&self, method: Method, bytes: &[u8]) -> Result<String, Failure> {
        let response: AuthenticationResponse =
            serde_json::from_slice(bytes).map_err(|_| Failure::Failed)?;
        let mut parts = response.access_token.split('.');
        let (Some(header), Some(payload), Some(signature), None) =
            (parts.next(), parts.next(), parts.next(), parts.next())
        else {
            return Err(Failure::Failed);
        };
        let payload = URL_SAFE_NO_PAD
            .decode(payload)
            .map_err(|_| Failure::Failed)?;
        let claims: Claims = serde_json::from_slice(&payload).map_err(|_| Failure::Failed)?;
        let profile = response.user;
        if header.is_empty()
            || signature.is_empty()
            || response.impersonator.is_some()
            || !response
                .authentication_method
                .as_deref()
                .is_some_and(|used| method.accepts(used, &profile))
            || claims.client_id != self.client_id
            || claims.sub != profile.id
            || !provider_id(&claims.sub, "user_")
            || !provider_id(&claims.sid, "session_")
            || claims.exp <= now().as_secs()
        {
            return Err(Failure::Denied);
        }
        let signed_in = SignedUp {
            time: now().as_secs(),
            method: if response.authentication_method.as_deref() == Some("GoogleOAuth") {
                SignUpMethod::Google
            } else {
                SignUpMethod::Email
            },
        };
        let name = format!(
            "{} {}",
            profile.first_name.unwrap_or_default(),
            profile.last_name.unwrap_or_default()
        );
        let name = name.trim();
        let name: String = if name.is_empty() {
            &profile.email
        } else {
            name
        }
        .chars()
        .take(NAME_CHARS)
        .collect();
        let account = account_id(&self.client_id, &profile.id);
        self.storage
            .sign_in(&account, &name, &profile.email, signed_in)
            .and_then(|()| self.sessions.start(&account, claims.sid))
            .map_err(|_| Failure::Failed)
    }
}

/// Depends on nothing that a person can change, such as an email address or a way to sign in.
pub(super) fn account_id(client_id: &str, user: &str) -> String {
    let key = Sha256::digest(format!("{client_id}\0{user}"));
    format!("workos:{}", hex::encode(key))
}

pub(super) fn provider_id(value: &str, prefix: &str) -> bool {
    value
        .strip_prefix(prefix)
        .is_some_and(|id| !id.is_empty() && id.bytes().all(|byte| byte.is_ascii_alphanumeric()))
}

#[derive(Deserialize)]
struct Logout {
    nonce: String,
}

async fn logout(
    State(workos): State<Arc<WorkOs>>,
    headers: HeaderMap,
    form: Result<Form<Logout>, FormRejection>,
) -> Result<Response, Failure> {
    let Form(form) = form.map_err(|_| Failure::Failed)?;
    let (token, holder) = workos.session(&headers).ok_or(Failure::Failed)?;
    if nonce(token) != form.nonce {
        return Err(Failure::Failed);
    }
    let mut url = Url::parse("https://api.workos.com/user_management/sessions/logout")
        .map_err(|_| Failure::Failed)?;
    url.query_pairs_mut()
        .append_pair("session_id", &holder.provider_id);
    if let Origin::Https(origin) = &workos.origin {
        url.query_pairs_mut()
            .append_pair("return_to", origin.as_str());
    }
    let (service, token) = (workos.clone(), token.to_owned());
    spawn_blocking(move || service.sessions.end(&token))
        .await
        .map_err(|_| Failure::SignOut)?
        .map_err(|_| Failure::SignOut)?;
    Ok(workos.redirect(url.as_str(), "", 0))
}
