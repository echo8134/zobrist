//! Shared reference searches and private, versioned analyses for the local web client.

mod accounts;
mod analyses;
mod references;
mod reports;
mod web;
mod workos;

#[cfg(test)]
mod tests;

use std::error::Error;
use std::net::Ipv4Addr;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use axum::extract::{Request, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Extension, Json, Router};
use clap::Parser;
use serde_json::json;
use tokio::net::TcpListener;

use accounts::{Accounts, User};
use reports::Reports;

#[derive(Parser)]
#[command(about = "Serve a local zobrist library on 127.0.0.1")]
struct Arguments {
    /// JSON file listing collections, users and access code hashes.
    #[arg(long)]
    config: PathBuf,
    /// TCP port to listen on.
    #[arg(long)]
    port: u16,
    /// Directory containing the built web client.
    #[arg(long)]
    web: Option<PathBuf>,
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<(), Box<dyn Error>> {
    let arguments = Arguments::parse();
    let app = router(
        &arguments.config,
        arguments.web.as_deref(),
        Reports::from_environment()?,
        arguments.port,
        workos::exchange,
    )?;
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, arguments.port)).await?;
    axum::serve(listener, app).await?;
    Ok(())
}

fn router(
    config: &Path,
    web: Option<&Path>,
    reports: Reports,
    port: u16,
    exchange: workos::Exchange,
) -> Result<Router, Box<dyn Error>> {
    let accounts = Arc::new(Accounts::load(config)?);
    let auth = workos::routes(accounts.workos.clone(), port, exchange)?;
    let web_errors = reports.web.is_some();
    let api = Router::new()
        .route(
            "/me",
            get(move |Extension(user): Extension<User>| async move {
                let mut response = Json(user).into_response();
                if web_errors {
                    response
                        .headers_mut()
                        .insert("x-zobrist-web-errors", HeaderValue::from_static("1"));
                }
                response
            }),
        )
        .merge(references::routes())
        .merge(analyses::routes(config.with_added_extension("analyses")))
        .fallback(|| async { ApiError(StatusCode::NOT_FOUND, "Unknown endpoint.") });
    let api = reports
        .attach(api)
        .method_not_allowed_fallback(|| async {
            ApiError(StatusCode::METHOD_NOT_ALLOWED, "Method not allowed.")
        })
        .layer(middleware::from_fn_with_state(accounts, authenticate));
    let mut app = auth.nest_service("/api", api);
    if let Some(directory) = web {
        app = app.merge(web::routes(directory)?);
    }
    Ok(app)
}

async fn authenticate(
    State(accounts): State<Arc<Accounts>>,
    mut request: Request,
    next: Next,
) -> Response {
    let mut response = if let Some(user) = accounts.identify(request.headers()) {
        request.headers_mut().remove(header::AUTHORIZATION);
        request.headers_mut().remove(header::COOKIE);
        request.headers_mut().remove(workos::NONCE);
        request.extensions_mut().insert(user);
        next.run(request).await
    } else {
        let mut response =
            ApiError(StatusCode::UNAUTHORIZED, "Invalid access code.").into_response();
        response
            .headers_mut()
            .insert(header::WWW_AUTHENTICATE, HeaderValue::from_static("Bearer"));
        response
    };
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

struct ApiError(StatusCode, &'static str);

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.0, Json(json!({ "error": self.1 }))).into_response()
    }
}
