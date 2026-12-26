//! Error reports of the server and the web client. Only fixed categories leave the server.

use std::collections::HashMap;
use std::env;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use axum::extract::Request;
use axum::http::{Method, StatusCode};
use axum::middleware::{self, Next};
use axum::routing::post;
use axum::{Json, Router};
use sentry::protocol::Event;
use sentry::transports::DefaultTransportFactory;
use sentry::types::{Dsn, Scheme};
use sentry::{ClientOptions, Level, Transport, TransportFactory, TransportOptions};
use serde::Deserialize;

use crate::ApiError;

pub(super) struct Reports {
    pub(super) server: Option<Arc<dyn Transport>>,
    pub(super) web: Option<Arc<dyn Transport>>,
    pub(super) clock: fn() -> Instant,
}

impl Default for Reports {
    fn default() -> Self {
        Self {
            server: None,
            web: None,
            clock: Instant::now,
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum WebError {
    Script,
    Promise,
}

impl Reports {
    pub(super) fn from_environment() -> Result<Self, &'static str> {
        // A build can carry its destinations. A variable at the start wins, and an empty one turns
        // the reports off.
        let load = |name, built_in: Option<&str>| match env::var(name) {
            Ok(value) => destination(&value),
            Err(_) => destination(built_in.unwrap_or_default()),
        };
        Ok(Self {
            server: load(
                "ZOBRIST_SENTRY_SERVER_DSN",
                option_env!("ZOBRIST_SENTRY_SERVER_DSN"),
            )?,
            web: load(
                "ZOBRIST_SENTRY_WEB_DSN",
                option_env!("ZOBRIST_SENTRY_WEB_DSN"),
            )?,
            ..Self::default()
        })
    }

    pub(super) fn attach(self, mut api: Router) -> Router {
        if let Some(web) = self.web {
            let budget = Arc::new(Budget::new(self.clock));
            api = api.route(
                "/errors",
                post(move |body: Result<Json<WebError>, _>| async move {
                    let Json(error) = body.map_err(|_| {
                        ApiError(StatusCode::BAD_REQUEST, "Invalid error category.")
                    })?;
                    let message = match error {
                        WebError::Script => "Uncaught web error",
                        WebError::Promise => "Unhandled web promise rejection",
                    };
                    // The count for the administrators goes on, so the page gets the same answer.
                    if budget.take(message) {
                        send(web.as_ref(), "javascript", message);
                    }
                    Ok::<_, ApiError>(Json(()))
                }),
            );
        }
        if let Some(server) = self.server {
            let budget = Arc::new(Budget::new(self.clock));
            api = api.layer(middleware::from_fn(move |request: Request, next: Next| {
                let (server, budget) = (server.clone(), budget.clone());
                async move {
                    let message = match (request.uri().path().split('/').nth(1), request.method()) {
                        (Some("analyses"), &Method::GET | &Method::HEAD) => "Analysis read failed",
                        (Some("analyses"), _) => "Analysis save failed",
                        (Some("collections"), _) => "Reference read failed",
                        _ => "Server request failed",
                    };
                    let response = next.run(request).await;
                    if response.status().is_server_error() && budget.take(message) {
                        send(server.as_ref(), "native", message);
                    }
                    response
                }
            }));
        }
        api
    }
}

/// Lets one report of each kind leave in an hour, so that an error that repeats does not use up the
/// monthly quota and hides no other kind. It counts for all accounts together and needs no record
/// of who reported.
struct Budget {
    clock: fn() -> Instant,
    sent: Mutex<HashMap<&'static str, Instant>>,
}

impl Budget {
    const PAUSE: Duration = Duration::from_hours(1);

    fn new(clock: fn() -> Instant) -> Self {
        Self {
            clock,
            sent: Mutex::default(),
        }
    }

    /// Whether this report may leave.
    fn take(&self, message: &'static str) -> bool {
        let mut sent = self.sent.lock().unwrap_or_else(PoisonError::into_inner);
        let now = (self.clock)();
        let free = sent
            .get(message)
            .is_none_or(|last| now.saturating_duration_since(*last) >= Self::PAUSE);
        if free {
            sent.insert(message, now);
        }
        free
    }
}

pub(super) fn destination(value: &str) -> Result<Option<Arc<dyn Transport>>, &'static str> {
    if value.is_empty() {
        return Ok(None);
    }
    let invalid = "Expected a public Sentry HTTPS DSN in the EU region.";
    let dsn = value.parse::<Dsn>().map_err(|_| invalid)?;
    if dsn.scheme() != Scheme::Https
        || dsn.port() != 443
        || !dsn.host().ends_with(".ingest.de.sentry.io")
        || dsn.path() != "/"
        || dsn.secret_key().is_some()
    {
        return Err(invalid);
    }
    // Use only the SDK transport. A global client could attach context or loss reports.
    let options =
        TransportOptions::try_from_client_options(&ClientOptions::from(dsn)).ok_or(invalid)?;
    Ok(Some(
        DefaultTransportFactory.create_transport_with_options(options),
    ))
}

fn send(transport: &dyn Transport, platform: &'static str, message: &'static str) {
    let event = Event {
        level: Level::Error,
        environment: Some("live".into()),
        platform: platform.into(),
        message: Some(message.into()),
        ..Event::default()
    };
    transport.send_envelope(event.into());
}
