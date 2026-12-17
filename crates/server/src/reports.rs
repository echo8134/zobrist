//! Error reports for the local preview. Only fixed categories leave the server.

use std::env;
use std::sync::Arc;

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

#[derive(Default)]
pub(super) struct Reports {
    pub(super) server: Option<Arc<dyn Transport>>,
    pub(super) web: Option<Arc<dyn Transport>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum WebError {
    Script,
    Promise,
}

impl Reports {
    pub(super) fn from_environment() -> Result<Self, &'static str> {
        let load = |name| destination(&env::var(name).unwrap_or_default());
        Ok(Self {
            server: load("ZOBRIST_SENTRY_SERVER_DSN")?,
            web: load("ZOBRIST_SENTRY_WEB_DSN")?,
        })
    }

    pub(super) fn attach(self, mut api: Router) -> Router {
        if let Some(web) = self.web {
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
                    send(web.as_ref(), "javascript", message);
                    Ok::<_, ApiError>(Json(()))
                }),
            );
        }
        if let Some(server) = self.server {
            api = api.layer(middleware::from_fn(move |request: Request, next: Next| {
                let server = server.clone();
                async move {
                    let message = match (request.uri().path().split('/').nth(1), request.method()) {
                        (Some("analyses"), &Method::GET | &Method::HEAD) => "Analysis read failed",
                        (Some("analyses"), _) => "Analysis save failed",
                        (Some("collections"), _) => "Reference read failed",
                        _ => "Server request failed",
                    };
                    let response = next.run(request).await;
                    if response.status().is_server_error() {
                        send(server.as_ref(), "native", message);
                    }
                    response
                }
            }));
        }
        api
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
        environment: Some("local".into()),
        platform: platform.into(),
        message: Some(message.into()),
        ..Event::default()
    };
    transport.send_envelope(event.into());
}
