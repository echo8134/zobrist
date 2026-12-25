//! Optional, process-local `AuthKit` sign-in through the system browser.

use std::io::{self, Read as _, Write as _};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::sync::{Arc, Mutex, PoisonError, Weak};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use ts_rs::TS;
use ureq::tls::{RootCerts, TlsConfig, TlsProvider};
use url::Url;

const SIGN_IN: &str = "/desktop/callback";
const SIGN_OUT: &str = "/desktop/signed-out";
const FAILED: &str = "Could not sign in to Zobrist. Try again.";
const DENIED: &str = "Google sign-in was refused. Try again.";
const CANCELLED: &str = "Sign-in cancelled.";
const LOCAL_ONLY: &str =
    "Signed out on this device. WorkOS sign-out could not be confirmed in the browser.";
const TIMEOUT: &str = "Sign-in timed out. Try again.";

/// Actions available on the Zobrist row.
#[derive(Deserialize, TS)]
pub enum ZobristAction {
    /// Read the current session.
    State,
    /// Ask Google to identify the player through `WorkOS`.
    SignIn,
    /// Stop waiting for the browser.
    Cancel,
    /// Forget the local session before visiting `WorkOS`.
    SignOut,
}

/// Only presentation data crosses IPC.
#[derive(Debug, PartialEq, Eq, Serialize, TS)]
#[serde(tag = "state")]
pub enum ZobristRow {
    /// No public client was configured.
    Disabled,
    /// The player may start a new sign-in.
    SignedOut {
        /// An optional reason the last session or attempt ended.
        message: Option<String>,
    },
    /// The player can cancel the browser request.
    Waiting,
    /// The callback has been accepted.
    Finishing,
    /// This device has already forgotten the session.
    SigningOut,
    /// A valid session in this process only.
    SignedIn {
        /// Display only, never used for identity.
        name: String,
        /// Ask Rust to check the session again after this many seconds.
        #[serde(rename = "checkAfter")]
        check_after: u32,
    },
}

/// The optional Zobrist account for this app instance. Clones share one session.
#[derive(Clone)]
pub struct ZobristAccount {
    provider: Option<Provider>,
    status: Arc<Mutex<Status>>,
}

#[derive(Clone)]
struct Provider {
    client_id: String,
    origin: String,
}

struct Session {
    // This is the web preview's private profile key. Never send it to the view.
    _user_id: String,
    name: String,
    sid: String,
    expires: u64,
}

enum Status {
    SignedOut(Option<&'static str>),
    Waiting { _ticket: Arc<()>, signing_out: bool },
    Finishing,
    SignedIn(Session),
}

impl Status {
    fn expire(&mut self, now: u64) {
        if matches!(self, Self::SignedIn(session) if session.expires <= now) {
            *self = Self::SignedOut(Some("Your session expired. Sign in again."));
        }
    }

    fn row(&self, now: u64) -> ZobristRow {
        match self {
            Self::SignedOut(message) => ZobristRow::SignedOut {
                message: message.map(str::to_owned),
            },
            Self::Waiting {
                signing_out: false, ..
            } => ZobristRow::Waiting,
            Self::Waiting {
                signing_out: true, ..
            } => ZobristRow::SigningOut,
            Self::Finishing => ZobristRow::Finishing,
            Self::SignedIn(session) => ZobristRow::SignedIn {
                name: session.name.clone(),
                check_after: u32::try_from(session.expires.saturating_sub(now))
                    .unwrap_or(60)
                    .min(60),
            },
        }
    }
}

impl ZobristAccount {
    /// Without a public client ID the app stays local, with no listener or network request.
    #[must_use]
    pub fn from_environment() -> Self {
        #[cfg(not(feature = "webdriver"))]
        let provider = std::env::var("ZOBRIST_WORKOS_CLIENT_ID")
            .ok()
            .filter(|id| valid_id(id, "client_"))
            .map(|client_id| Provider {
                client_id,
                origin: "https://api.workos.com".to_owned(),
            });
        // A driver build must never record a real browser address or contact WorkOS.
        #[cfg(feature = "webdriver")]
        let provider = std::env::var("ZOBRIST_TEST_WORKOS_PORT")
            .ok()
            .and_then(|port| port.parse::<u16>().ok())
            .map(|port| Provider {
                client_id: "client_fixture".to_owned(),
                origin: format!("http://127.0.0.1:{port}"),
            });
        Self {
            provider,
            status: Arc::new(Mutex::new(Status::SignedOut(None))),
        }
    }

    /// Whether the player is signed in, or nothing when this copy cannot sign in.
    pub(super) fn signed_in(&self) -> Option<bool> {
        self.provider.as_ref()?;
        let mut status = self.status.lock().unwrap_or_else(PoisonError::into_inner);
        status.expire(now());
        Some(matches!(*status, Status::SignedIn(_)))
    }

    pub(super) fn apply(
        &self,
        action: ZobristAction,
        open: impl FnOnce(&str) -> io::Result<()>,
        focus: impl FnOnce() + Send + 'static,
    ) -> io::Result<ZobristRow> {
        let Some(provider) = &self.provider else {
            return Ok(ZobristRow::Disabled);
        };
        let mut status = self.status.lock().map_err(|_| io::Error::other(FAILED))?;
        let now = now();
        status.expire(now);
        match (action, &*status) {
            (ZobristAction::SignIn, Status::SignedOut(_)) => {
                *status = self.start(provider, None, open, focus);
            }
            (ZobristAction::Cancel, Status::Waiting { signing_out, .. }) => {
                *status = Status::SignedOut(signing_out.then_some(LOCAL_ONLY));
            }
            (ZobristAction::SignOut, Status::SignedIn(session)) => {
                let sid = session.sid.clone();
                *status = Status::SignedOut(None);
                *status = self.start(provider, Some(&sid), open, focus);
            }
            _ => {}
        }
        Ok(status.row(now))
    }

    fn start(
        &self,
        provider: &Provider,
        sid: Option<&str>,
        open: impl FnOnce(&str) -> io::Result<()>,
        focus: impl FnOnce() + Send + 'static,
    ) -> Status {
        let signing_out = sid.is_some();
        let failure = if signing_out { LOCAL_ONLY } else { FAILED };
        let Ok(attempt) = Attempt::listen(provider, sid) else {
            return Status::SignedOut(Some(failure));
        };
        if open(attempt.address.as_str()).is_err() {
            return Status::SignedOut(Some(if signing_out {
                LOCAL_ONLY
            } else {
                "Could not open your browser. Try again."
            }));
        }
        // Only this waiting state owns the ticket. Cancelling also invalidates late callbacks
        // that are already inside accept or read when a new attempt starts.
        let ticket = Arc::new(());
        let pending = Arc::downgrade(&ticket);
        let status = self.status.clone();
        let provider = provider.clone();
        let worker = std::thread::Builder::new().spawn(move || {
            attempt.finish(&provider, &status, &pending, focus);
        });
        if worker.is_err() {
            return Status::SignedOut(Some(failure));
        }
        Status::Waiting {
            _ticket: ticket,
            signing_out,
        }
    }
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn random() -> io::Result<String> {
    let mut bytes = [0; 32];
    getrandom::fill(&mut bytes).map_err(|_| io::Error::other(FAILED))?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

struct Attempt {
    listener: TcpListener,
    host: String,
    address: Url,
    proof: Option<Proof>,
    deadline: Instant,
}

struct Proof {
    state: String,
    verifier: String,
}

#[derive(Deserialize)]
struct Callback {
    state: String,
    code: Option<String>,
    error: Option<String>,
}

enum Return {
    SignIn(String),
    Refused(&'static str),
    SignOut,
}

impl Attempt {
    fn listen(provider: &Provider, sid: Option<&str>) -> io::Result<Self> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
        listener.set_nonblocking(true)?;
        let host = listener.local_addr()?.to_string();
        let mut address = Url::parse(&provider.origin).map_err(io::Error::other)?;
        let proof = if let Some(sid) = sid {
            address.set_path("/user_management/sessions/logout");
            address.query_pairs_mut().extend_pairs([
                ("session_id", sid),
                ("return_to", &format!("http://{host}{SIGN_OUT}")),
            ]);
            None
        } else {
            let state = random()?;
            let verifier = random()?;
            let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
            address.set_path("/user_management/authorize");
            address.query_pairs_mut().extend_pairs([
                ("client_id", provider.client_id.as_str()),
                ("redirect_uri", &format!("http://{host}{SIGN_IN}")),
                ("provider", "GoogleOAuth"),
                ("response_type", "code"),
                ("state", &state),
                ("code_challenge", &challenge),
                ("code_challenge_method", "S256"),
            ]);
            Some(Proof { state, verifier })
        };
        let seconds = if proof.is_some() { 300 } else { 60 };
        Ok(Self {
            listener,
            host,
            address,
            proof,
            deadline: Instant::now() + Duration::from_secs(seconds),
        })
    }

    fn callback(&self, bytes: &[u8]) -> Option<Return> {
        let mut headers = [httparse::EMPTY_HEADER; 64];
        let mut request = httparse::Request::new(&mut headers);
        if !request.parse(bytes).ok()?.is_complete() || request.method != Some("GET") {
            return None;
        }
        let mut hosts = request
            .headers
            .iter()
            .filter(|h| h.name.eq_ignore_ascii_case("host"));
        if hosts.next()?.value != self.host.as_bytes() || hosts.next().is_some() {
            return None;
        }
        let target = request.path?;
        let Some(proof) = &self.proof else {
            return (target == SIGN_OUT).then_some(Return::SignOut);
        };
        let (path, query) = target.split_once('?')?;
        if path != SIGN_IN {
            return None;
        }
        let callback: Callback = serde_urlencoded::from_str(query).ok()?;
        if callback.state != proof.state {
            return None;
        }
        match (callback.code, callback.error.as_deref()) {
            (Some(code), None) if !code.is_empty() => Some(Return::SignIn(code)),
            (None, Some("access_denied")) => Some(Return::Refused(CANCELLED)),
            (None, Some(_)) => Some(Return::Refused(DENIED)),
            _ => None,
        }
    }

    fn receive(&self, pending: &Weak<()>) -> Result<(TcpStream, Return), &'static str> {
        while pending.strong_count() > 0 && Instant::now() < self.deadline {
            match self.listener.accept() {
                Ok((mut stream, _)) => {
                    let mut bytes = [0; 16 * 1024];
                    if let Ok(length) = read_request(&mut stream, &mut bytes)
                        && let Some(result) = self.callback(&bytes[..length])
                        && Instant::now() < self.deadline
                    {
                        return Ok((stream, result));
                    }
                    reply(
                        &mut stream,
                        "400 Bad Request",
                        "Invalid callback. Return to Zobrist.",
                    );
                }
                Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(40));
                }
                Err(_) => return Err(FAILED),
            }
        }
        Err(TIMEOUT)
    }

    fn finish(
        self,
        provider: &Provider,
        status: &Mutex<Status>,
        pending: &Weak<()>,
        focus: impl FnOnce(),
    ) {
        let result = self.receive(pending);
        drop(self.listener);
        {
            let Ok(mut current) = status.lock() else {
                return;
            };
            if pending.strong_count() == 0 {
                return;
            }
            *current = Status::Finishing;
        }
        let (mut stream, outcome) = match result {
            Ok((stream, callback)) => {
                let outcome = match (callback, self.proof) {
                    (Return::SignIn(code), Some(proof)) => provider
                        .exchange(&code, &proof.verifier)
                        .map(Status::SignedIn),
                    (Return::SignOut, None) => Ok(Status::SignedOut(None)),
                    (Return::Refused(message), _) => Err(message),
                    _ => Err(FAILED),
                };
                (Some(stream), outcome)
            }
            Err(message) => (
                None,
                Err(if self.proof.is_some() {
                    message
                } else {
                    LOCAL_ONLY
                }),
            ),
        };
        let message = match &outcome {
            Ok(Status::SignedIn(_)) => "Signed in. You can close this tab and return to Zobrist.",
            Ok(_) => "Signed out. You can close this tab and return to Zobrist.",
            Err(message) => message,
        };
        if let Ok(mut current) = status.lock() {
            *current = outcome.unwrap_or_else(|reason| Status::SignedOut(Some(reason)));
        }
        if let Some(stream) = &mut stream {
            reply(stream, "200 OK", message);
            focus();
        }
    }
}

fn read_request(stream: &mut TcpStream, buffer: &mut [u8]) -> io::Result<usize> {
    // Windows inherits the listener's nonblocking mode, which bypasses read timeouts.
    stream.set_nonblocking(false)?;
    let deadline = Instant::now() + Duration::from_secs(1);
    let mut length = 0;
    while length < buffer.len() && Instant::now() < deadline {
        stream.set_read_timeout(Some(deadline.saturating_duration_since(Instant::now())))?;
        let read = stream.read(&mut buffer[length..])?;
        if read == 0 {
            break;
        }
        let start = length.saturating_sub(3);
        length += read;
        if buffer[start..length]
            .windows(4)
            .any(|bytes| bytes == b"\r\n\r\n")
        {
            return Ok(length);
        }
    }
    Err(io::Error::other(FAILED))
}

fn reply(stream: &mut TcpStream, status: &str, message: &str) {
    if stream
        .set_write_timeout(Some(Duration::from_secs(1)))
        .is_ok()
    {
        drop(write!(
            stream,
            "HTTP/1.1 {status}\r\nConnection: close\r\nContent-Type: text/plain; charset=utf-8\r\n\
             Cache-Control: no-store\r\nReferrer-Policy: no-referrer\r\n\
             Content-Security-Policy: default-src 'none'\r\nContent-Length: {}\r\n\r\n{message}",
            message.len()
        ));
    }
}

#[derive(Deserialize)]
struct AuthenticationResponse {
    user: Profile,
    access_token: String,
    authentication_method: String,
    impersonator: Option<serde::de::IgnoredAny>,
}

#[derive(Deserialize)]
struct Profile {
    id: String,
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

fn valid_id(id: &str, prefix: &str) -> bool {
    id.strip_prefix(prefix).is_some_and(|tail| {
        !tail.is_empty() && tail.bytes().all(|byte| byte.is_ascii_alphanumeric())
    })
}

impl Provider {
    fn exchange(&self, code: &str, verifier: &str) -> Result<Session, &'static str> {
        let request = serde_json::json!({
            "client_id": self.client_id,
            "grant_type": "authorization_code",
            "code": code,
            "code_verifier": verifier,
        });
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
            .post(format!("{}/user_management/authenticate", self.origin))
            .header("Content-Type", "application/json")
            .send(request.to_string().as_bytes())
            .map_err(|_| FAILED)?;
        if response.status().is_client_error() {
            return Err(DENIED);
        }
        if response.status().as_u16() != 200 {
            return Err(FAILED);
        }
        let bytes = response
            .body_mut()
            .with_config()
            .limit(256 * 1024)
            .read_to_vec()
            .map_err(|_| FAILED)?;
        self.session(&bytes)
    }

    // Only metadata from the direct TLS response. Never accept a token from IPC or a callback.
    fn session(&self, bytes: &[u8]) -> Result<Session, &'static str> {
        let response: AuthenticationResponse = serde_json::from_slice(bytes).map_err(|_| FAILED)?;
        let mut parts = response.access_token.split('.');
        let (Some(header), Some(payload), Some(signature), None) =
            (parts.next(), parts.next(), parts.next(), parts.next())
        else {
            return Err(FAILED);
        };
        let payload = URL_SAFE_NO_PAD.decode(payload).map_err(|_| FAILED)?;
        let claims: Claims = serde_json::from_slice(&payload).map_err(|_| FAILED)?;
        let profile = response.user;
        if header.is_empty()
            || signature.is_empty()
            || response.impersonator.is_some()
            || response.authentication_method != "GoogleOAuth"
            || claims.client_id != self.client_id
            || claims.sub != profile.id
            || !valid_id(&claims.sub, "user_")
            || !valid_id(&claims.sid, "session_")
            || claims.exp <= now()
        {
            return Err(DENIED);
        }
        let key = Sha256::digest(format!("{}\0{}", self.client_id, profile.id));
        let name = format!(
            "{} {}",
            profile.first_name.unwrap_or_default(),
            profile.last_name.unwrap_or_default()
        );
        let name = name.trim();
        Ok(Session {
            _user_id: format!("workos:{}", hex::encode(key)),
            name: if name.is_empty() { "Google" } else { name }.to_owned(),
            sid: claims.sid,
            expires: claims.exp,
        })
    }
}

#[cfg(test)]
impl ZobristAccount {
    /// An account for tests: without a way to sign in, signed out or signed in.
    pub(super) fn sample(signed_in: Option<bool>) -> Self {
        let status = if signed_in == Some(true) {
            Status::SignedIn(Session {
                _user_id: "workos:sample".to_owned(),
                name: "Alice".to_owned(),
                sid: "session_Example".to_owned(),
                expires: u64::MAX,
            })
        } else {
            Status::SignedOut(None)
        };
        Self {
            provider: signed_in.map(|_| Provider {
                client_id: "client_preview".to_owned(),
                origin: "https://api.workos.com".to_owned(),
            }),
            status: Arc::new(Mutex::new(status)),
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    fn provider() -> Provider {
        Provider {
            client_id: "client_preview".to_owned(),
            origin: "https://api.workos.com".to_owned(),
        }
    }

    fn authentication(claims: &Value) -> Value {
        let payload = URL_SAFE_NO_PAD.encode(claims.to_string());
        json!({
            "authentication_method": "GoogleOAuth",
            "user": {"id": "user_One", "first_name": "Alice"},
            "access_token": format!("header.{payload}.signature"),
            "refresh_token": "unused",
        })
    }

    fn claims() -> Value {
        json!({"client_id":"client_preview", "sub":"user_One", "sid":"session_Example", "exp":now()+300})
    }

    #[test]
    fn same_private_profile_as_the_web_preview_until_expiry() {
        let claims = claims();
        let response = authentication(&claims);
        let session = provider().session(response.to_string().as_bytes()).unwrap();
        // Matches the /api/me assertion in the server's WorkOS tests.
        let Session {
            _user_id: ref id, ..
        } = session;
        assert_eq!(
            id,
            "workos:f3e11feade7a88e6c0532ad312001651c6c341d383c09a752761815fd8f79ba2"
        );
        let expires = session.expires;
        let mut status = Status::SignedIn(session);
        assert_eq!(
            serde_json::to_value(status.row(expires - 2)).unwrap(),
            json!({"state":"SignedIn", "name":"Alice", "checkAfter":2})
        );
        status.expire(expires);
        assert_eq!(
            serde_json::to_value(status.row(expires)).unwrap(),
            json!({"state":"SignedOut", "message":"Your session expired. Sign in again."})
        );
        let mut fields = claims;
        fields["sub"] = json!("user_Two");
        let mut other = authentication(&fields);
        other["user"]["id"] = json!("user_Two");
        let other = provider().session(other.to_string().as_bytes()).unwrap();
        let Session {
            _user_id: other_id, ..
        } = other;
        assert_ne!(
            other_id,
            "workos:f3e11feade7a88e6c0532ad312001651c6c341d383c09a752761815fd8f79ba2"
        );
    }

    #[test]
    fn rejects_inconsistent_expired_or_impersonated_exchange_responses() {
        for (field, value) in [
            ("sub", json!("user_Other")),
            ("client_id", json!("client_wrong")),
            ("sid", json!("session_a&return_to=elsewhere")),
            ("exp", json!(now())),
        ] {
            let mut fields = claims();
            fields[field] = value;
            let response = authentication(&fields);
            assert!(provider().session(response.to_string().as_bytes()).is_err());
        }
        for (field, value) in [
            ("impersonator", json!({})),
            ("authentication_method", json!("Password")),
            ("access_token", json!("malformed")),
        ] {
            let mut response = authentication(&claims());
            response[field] = value;
            assert!(provider().session(response.to_string().as_bytes()).is_err());
        }
    }

    #[test]
    fn only_a_single_matching_browser_return_is_accepted() {
        let attempt = Attempt::listen(&provider(), None).unwrap();
        let state = &attempt.proof.as_ref().unwrap().state;
        let host = &attempt.host;
        let callback = |path: &str, host: &str| {
            attempt.callback(format!("GET {path} HTTP/1.1\r\nHost: {host}\r\n\r\n").as_bytes())
        };
        let path = format!("/desktop/callback?state={state}&code=example");
        assert!(callback(&path, "localhost").is_none());
        assert!(callback(&path, &format!("{host}\r\nHost: {host}")).is_none());
        assert!(callback("/desktop/callback?state=wrong&code=example", host).is_none());
        assert!(callback(&path.replace("desktop", "auth"), host).is_none());
        assert!(callback(&format!("{path}&state={state}"), host).is_none());
        assert!(callback(&format!("{path}&code=again"), host).is_none());
        assert!(callback(&format!("{path}&error=denied"), host).is_none());
        assert!(matches!(callback(&path, host), Some(Return::SignIn(code)) if code == "example"));
    }

    #[test]
    fn accepts_a_browser_request_split_across_writes() {
        let mut attempt = Attempt::listen(&provider(), None).unwrap();
        let state = &attempt.proof.as_ref().unwrap().state;
        let mut browser = TcpStream::connect(&attempt.host).unwrap();
        write!(
            browser,
            "GET /desktop/callback?state={state}&code=example HTTP/1.1\r\n"
        )
        .unwrap();
        let host = attempt.host.clone();
        let rest = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(150));
            write!(browser, "Host: {host}\r\n\r\n")
        });
        let ticket = Arc::new(());
        attempt.deadline = Instant::now() + Duration::from_secs(2);
        let result = attempt.receive(&Arc::downgrade(&ticket));
        rest.join().unwrap().unwrap();
        assert!(matches!(result, Ok((_, Return::SignIn(code))) if code == "example"));
    }

    #[test]
    fn browser_failure_does_not_restore_a_signed_out_session() {
        let session = provider()
            .session(authentication(&claims()).to_string().as_bytes())
            .unwrap();
        let account = ZobristAccount {
            provider: Some(provider()),
            status: Arc::new(Mutex::new(Status::SignedIn(session))),
        };
        for (action, message) in [
            (
                ZobristAction::SignOut,
                "Signed out on this device. WorkOS sign-out could not be confirmed in the browser.",
            ),
            (
                ZobristAction::SignIn,
                "Could not open your browser. Try again.",
            ),
        ] {
            let row = account
                .apply(action, |_| Err(io::Error::other("private")), || {})
                .unwrap();
            assert_eq!(
                row,
                ZobristRow::SignedOut {
                    message: Some(message.to_owned())
                }
            );
        }
    }

    #[test]
    fn deadline_ends_an_attempt_without_opening_a_browser() {
        let mut attempt = Attempt::listen(&provider(), None).unwrap();
        attempt.deadline = Instant::now();
        let ticket = Arc::new(());
        let pending = Arc::downgrade(&ticket);
        let status = Mutex::new(Status::Waiting {
            _ticket: ticket,
            signing_out: false,
        });
        attempt.finish(&provider(), &status, &pending, || {});
        assert_eq!(
            status.lock().unwrap().row(now()),
            ZobristRow::SignedOut {
                message: Some("Sign-in timed out. Try again.".to_owned()),
            }
        );
    }
}
