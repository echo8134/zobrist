use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use axum::extract::rejection::{FormRejection, JsonRejection, QueryRejection};
use axum::extract::{Query, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::middleware;
use axum::response::{IntoResponse, Redirect, Response};
use axum::routing::{get, post};
use axum::{Extension, Form, Json, Router};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::task::spawn_blocking;
use ureq::tls::{RootCerts, TlsConfig, TlsProvider};
use url::Url;

use crate::ApiError;
use crate::accounts::{Collection, User, bearer};
use crate::origin::{Origin, single};
use crate::storage::Storage;

const COOKIE: &str = "zobrist_session";
pub(super) const NONCE: &str = "x-zobrist-session";

pub(super) struct WorkOs {
    client_id: String,
    collections: Vec<Collection>,
    origin: Origin,
    storage: Storage,
    browsers: Mutex<Browsers>,
}

#[derive(Default)]
struct Browsers {
    pending: HashMap<String, Attempt>,
    sessions: HashMap<String, Session>,
}

#[derive(Clone, Copy)]
enum Method {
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
        match self {
            Self::Google => method == "GoogleOAuth",
            Self::Email => {
                matches!(method, "Password" | "MagicAuth" | "GoogleOAuth") && profile.email_verified
            }
        }
    }
}

struct Attempt {
    method: Method,
    state: String,
    verifier: String,
    expires: u64,
}

struct Session {
    user: User,
    holder: Holder,
    sid: String,
    expires: u64,
}

/// A cookie opens only the session of a browser, and a bearer token only that of the desktop app.
enum Holder {
    Browser { nonce: String },
    Desktop,
}

impl Browsers {
    /// The session that the cookie opens, with its nonce.
    fn browser(&self, headers: &HeaderMap) -> Option<(&Session, &str)> {
        let session = self.sessions.get(cookie(headers)?)?;
        match &session.holder {
            Holder::Browser { nonce } => Some((session, nonce)),
            Holder::Desktop => None,
        }
    }

    fn desktop(&self, token: &str) -> Option<&Session> {
        self.sessions
            .get(token)
            .filter(|session| matches!(session.holder, Holder::Desktop))
    }
}

impl WorkOs {
    pub(super) fn new(
        client_id: String,
        collections: Vec<Collection>,
        origin: Origin,
        storage: Storage,
    ) -> Self {
        Self {
            client_id,
            collections,
            origin,
            storage,
            browsers: Mutex::default(),
        }
    }

    fn browsers(&self) -> Result<MutexGuard<'_, Browsers>, Failure> {
        let mut browsers = self.browsers.lock().map_err(|_| Failure::Failed)?;
        let now = now();
        browsers.pending.retain(|_, attempt| attempt.expires > now);
        browsers.sessions.retain(|_, session| session.expires > now);
        Ok(browsers)
    }

    pub(super) fn identify(&self, headers: &HeaderMap) -> Option<User> {
        if !self.origin.matches_host(headers) {
            return None;
        }
        let browsers = self.browsers().ok()?;
        let (session, nonce) = browsers.browser(headers)?;
        (single(headers, NONCE)? == nonce).then(|| session.user.clone())
    }

    pub(super) fn identify_desktop(&self, token: &str) -> Option<User> {
        Some(self.browsers().ok()?.desktop(token)?.user.clone())
    }

    /// Returns the secret that opens the session from now on.
    fn open(&self, session: Session) -> Result<String, Failure> {
        let id = random()?;
        let mut browsers = self.browsers()?;
        if session.expires <= now() || browsers.sessions.len() >= 128 {
            return Err(Failure::Failed);
        }
        browsers.sessions.insert(id.clone(), session);
        Ok(id)
    }
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn cookie(headers: &HeaderMap) -> Option<&str> {
    let mut cookies = headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|line| line.split(';'))
        .filter_map(|pair| pair.trim().split_once('='))
        .filter_map(|(name, value)| (name == COOKIE).then_some(value));
    let value = cookies.next()?;
    cookies.next().is_none().then_some(value)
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
}

impl IntoResponse for Failure {
    fn into_response(self) -> Response {
        Redirect::to(match self {
            Self::Cancelled => "/?login=cancelled",
            Self::Denied => "/?login=denied",
            Self::Failed => "/?login=failed",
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
            .route(
                "/auth/desktop",
                get(desktop_client)
                    .post(desktop_sign_in)
                    .layer(Extension(exchange)),
            )
            .route("/auth/desktop/logout", post(desktop_sign_out))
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

async fn session(
    State(workos): State<Arc<WorkOs>>,
    headers: HeaderMap,
) -> Result<Json<Value>, Failure> {
    let browsers = workos.browsers()?;
    let active = browsers.browser(&headers);
    Ok(Json(json!({
        "google": true,
        "nonce": active.map(|(_, nonce)| nonce),
        "expiresAt": active.map(|(session, _)| session.expires),
    })))
}

impl WorkOs {
    fn redirect(&self, url: &str, id: &str, lifetime: u64) -> Response {
        let mut cookie =
            format!("{COOKIE}={id}; Path=/; HttpOnly; SameSite=Lax; Max-Age={lifetime}");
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
    const LIFETIME: u64 = 600;
    let id = random()?;
    let state = random()?;
    let verifier = random()?;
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
    let mut browsers = workos.browsers()?;
    if browsers.browser(&headers).is_some() {
        return Err(Failure::Failed);
    }
    if let Some(previous) = cookie(&headers) {
        browsers.pending.remove(previous);
    }
    if browsers.pending.len() >= 128 {
        return Err(Failure::Failed);
    }
    browsers.pending.insert(
        id.clone(),
        Attempt {
            method,
            state,
            verifier,
            expires: now() + LIFETIME,
        },
    );
    Ok(workos.redirect(url.as_str(), &id, LIFETIME))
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
    let id = cookie(&headers).ok_or(Failure::Failed)?;
    let attempt = workos
        .browsers()?
        .pending
        .remove(id)
        .ok_or(Failure::Failed)?;
    let Query(query) = query.map_err(|_| Failure::Failed)?;
    if query.state != attempt.state {
        return Err(Failure::Failed);
    }
    let code = match (query.code, query.error.as_deref()) {
        (Some(code), None) if !code.is_empty() => code,
        (None, Some("access_denied")) => return Err(Failure::Cancelled),
        (None, Some(_)) => return Err(Failure::Denied),
        _ => return Err(Failure::Failed),
    };
    let holder = Holder::Browser { nonce: random()? };
    let session = redeem(
        &workos,
        exchange,
        vec![attempt.method],
        holder,
        &code,
        &attempt.verifier,
    )
    .await?;
    let lifetime = session.expires.saturating_sub(now());
    let id = workos.open(session)?;
    Ok(workos.redirect("/", &id, lifetime))
}

/// Lets `WorkOS` turn the code of a browser sign-in into a session, by one of these methods.
async fn redeem(
    workos: &Arc<WorkOs>,
    exchange: Exchange,
    methods: Vec<Method>,
    holder: Holder,
    code: &str,
    verifier: &str,
) -> Result<Session, Failure> {
    let request = json!({
        "client_id":workos.client_id,
        "grant_type":"authorization_code",
        "code":code,
        "code_verifier":verifier,
    });
    let service = workos.clone();
    spawn_blocking(move || service.session_from_exchange(&methods, holder, &exchange(&request)?))
        .await
        .map_err(|_| Failure::Failed)?
}

pub(super) fn exchange(request: &Value) -> Result<Vec<u8>, Failure> {
    let agent = ureq::Agent::config_builder()
        .tls_config(
            TlsConfig::builder()
                .provider(TlsProvider::NativeTls)
                .root_certs(RootCerts::PlatformVerifier)
                .build(),
        )
        .max_redirects(0)
        .http_status_as_error(false)
        .timeout_global(Some(Duration::from_secs(10)))
        .build()
        .new_agent();
    let mut response = agent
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
    fn session_from_exchange(
        &self,
        methods: &[Method],
        holder: Holder,
        bytes: &[u8],
    ) -> Result<Session, Failure> {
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
                .is_some_and(|used| methods.iter().any(|method| method.accepts(&used, &profile)))
            || claims.client_id != self.client_id
            || claims.sub != profile.id
            || !provider_id(&claims.sub, "user_")
            || !provider_id(&claims.sid, "session_")
            || claims.exp <= now()
        {
            return Err(Failure::Denied);
        }
        let name = format!(
            "{} {}",
            profile.first_name.unwrap_or_default(),
            profile.last_name.unwrap_or_default()
        );
        let name = name.trim();
        let user = User {
            id: account_id(&self.client_id, &profile.id),
            name: if name.is_empty() {
                &profile.email
            } else {
                name
            }
            .to_owned(),
            collections: self.collections.clone(),
        };
        self.storage
            .sign_in(&user.id, &user.name, &profile.email)
            .map_err(|_| Failure::Failed)?;
        Ok(Session {
            user,
            holder,
            sid: claims.sid,
            expires: claims.exp,
        })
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
    let id = cookie(&headers).ok_or(Failure::Failed)?;
    let mut browsers = workos.browsers()?;
    let (session, nonce) = browsers.browser(&headers).ok_or(Failure::Failed)?;
    if nonce != form.nonce {
        return Err(Failure::Failed);
    }
    let mut url = Url::parse("https://api.workos.com/user_management/sessions/logout")
        .map_err(|_| Failure::Failed)?;
    url.query_pairs_mut()
        .append_pair("session_id", &session.sid);
    if let Origin::Https(origin) = &workos.origin {
        url.query_pairs_mut()
            .append_pair("return_to", origin.as_str());
    }
    browsers.sessions.remove(id);
    Ok(workos.redirect(url.as_str(), "", 0))
}

/// The app signs in with this application of `WorkOS`, so that both sides agree on the account.
async fn desktop_client(State(workos): State<Arc<WorkOs>>) -> Json<Value> {
    Json(json!({ "clientId": workos.client_id }))
}

/// What the desktop app holds after its own sign-in in the browser of the system.
#[derive(Deserialize)]
struct DesktopSignIn {
    code: String,
    verifier: String,
}

async fn desktop_sign_in(
    State(workos): State<Arc<WorkOs>>,
    Extension(exchange): Extension<Exchange>,
    sign_in: Result<Json<DesktopSignIn>, JsonRejection>,
) -> Result<Json<Value>, ApiError> {
    let Json(sign_in) = sign_in.map_err(|error| ApiError(error.status(), "Invalid sign-in."))?;
    let refused = |failure| match failure {
        Failure::Cancelled | Failure::Denied => {
            ApiError(StatusCode::FORBIDDEN, "The sign-in was refused.")
        }
        Failure::Failed => ApiError(StatusCode::BAD_GATEWAY, "The sign-in failed."),
    };
    let session = redeem(
        &workos,
        exchange,
        vec![Method::Google, Method::Email],
        Holder::Desktop,
        &sign_in.code,
        &sign_in.verifier,
    )
    .await
    .map_err(refused)?;
    let mut answer = json!({
        "expiresAt": session.expires,
        "name": session.user.name,
        "sessionId": session.sid,
    });
    answer["token"] = workos.open(session).map_err(refused)?.into();
    Ok(Json(answer))
}

async fn desktop_sign_out(
    State(workos): State<Arc<WorkOs>>,
    headers: HeaderMap,
) -> Result<StatusCode, ApiError> {
    const ENDED: ApiError = ApiError(StatusCode::UNAUTHORIZED, "No such session.");
    let token = bearer(&headers).ok_or(ENDED)?;
    let mut browsers = workos.browsers().map_err(|_| ENDED)?;
    browsers.desktop(token).ok_or(ENDED)?;
    browsers.sessions.remove(token);
    Ok(StatusCode::NO_CONTENT)
}
