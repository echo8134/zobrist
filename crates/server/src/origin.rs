use std::sync::Arc;

use axum::Router;
use axum::extract::{Request, State};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use url::{Position, Url};

use crate::ApiError;

#[derive(Clone)]
pub(super) enum Origin {
    Local,
    Https(Arc<Url>),
}

impl Origin {
    pub(super) fn public(value: &str) -> Result<Self, &'static str> {
        let invalid = "Expected https://host[:port] without credentials, path, query or fragment.";
        let url = Url::parse(value).map_err(|_| invalid)?;
        // URL parsing can silently remove credentials, dot segments and control characters.
        let input = value.strip_suffix('/').unwrap_or(value);
        let canonical = url.origin().ascii_serialization();
        if url.scheme() != "https"
            || url.port() == Some(0)
            || !input
                .strip_suffix(":443")
                .unwrap_or(input)
                .eq_ignore_ascii_case(&canonical)
            || url.domain().is_some_and(|domain| {
                domain.split('.').any(|label| {
                    label.is_empty()
                        || label.starts_with('-')
                        || label.ends_with('-')
                        || !label
                            .bytes()
                            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
                })
            })
        {
            return Err(invalid);
        }
        Ok(Self::Https(Arc::new(url)))
    }

    pub(super) fn as_str(&self) -> &str {
        match self {
            Self::Local => "http://127.0.0.1:8134",
            Self::Https(url) => &url[..Position::AfterPort],
        }
    }

    pub(super) fn matches_host(&self, headers: &HeaderMap) -> bool {
        let Some(host) = single(headers, "host") else {
            return false;
        };
        match self {
            Self::Local => host == "127.0.0.1:8134",
            Self::Https(url) => {
                let host = if url.port().is_none() {
                    host.strip_suffix(":443").unwrap_or(host)
                } else {
                    host
                };
                host.eq_ignore_ascii_case(&url[Position::BeforeHost..Position::AfterPort])
            }
        }
    }

    pub(super) fn protect(&self, routes: Router) -> Router {
        routes.layer(middleware::from_fn_with_state(self.clone(), check))
    }
}

pub(super) fn single<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    let mut values = headers.get_all(name).iter();
    let value = values.next()?.to_str().ok()?;
    values.next().is_none().then_some(value)
}

async fn check(State(origin): State<Origin>, request: Request, next: Next) -> Response {
    let headers = request.headers();
    let check_origin = match origin {
        Origin::Local => request.method() == Method::POST,
        Origin::Https(_) => {
            !matches!(*request.method(), Method::GET | Method::HEAD)
                || headers.contains_key(header::ORIGIN)
        }
    };
    if !origin.matches_host(headers)
        || (check_origin && single(headers, "origin") != Some(origin.as_str()))
    {
        if matches!(origin, Origin::Local) {
            return StatusCode::FORBIDDEN.into_response();
        }
        return (
            [
                (header::CACHE_CONTROL, HeaderValue::from_static("no-store")),
                (
                    header::REFERRER_POLICY,
                    HeaderValue::from_static("no-referrer"),
                ),
            ],
            ApiError(StatusCode::FORBIDDEN, "Unexpected host or origin."),
        )
            .into_response();
    }
    next.run(request).await
}
