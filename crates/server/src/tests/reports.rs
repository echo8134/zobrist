use std::cell::Cell;
use std::fs;
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};

use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tower::ServiceExt;

use super::{Preview, arguments};
use crate::reports::Reports;

#[tokio::test]
async fn web_error_route_preserves_json_method_errors() {
    let mut preview = Preview::new();
    preview.app = crate::router(
        &arguments(
            &preview.directory.path().join("config.json"),
            &["--port", "8134"],
        ),
        Reports {
            web: Some(Arc::new(Sink::default())),
            ..Reports::default()
        },
        super::workos::exchange,
    )
    .unwrap();
    assert_eq!(
        preview
            .get(
                "/api/errors",
                &preview.alice,
                StatusCode::METHOD_NOT_ALLOWED
            )
            .await,
        json!({"error":"Method not allowed."}),
    );
}

#[derive(Default)]
pub(super) struct Sink(pub(super) Mutex<Vec<String>>);

impl sentry::Transport for Sink {
    fn send_envelope(&self, envelope: sentry::Envelope) {
        let mut bytes = Vec::new();
        envelope.to_writer(&mut bytes).unwrap();
        self.0
            .lock()
            .unwrap()
            .push(String::from_utf8(bytes).unwrap());
    }
}

#[tokio::test]
async fn error_reports_contain_only_the_fixed_event_fields() {
    let mut preview = Preview::new();
    let path = preview.directory.path().join("config.json");
    let report = |code: &str, body: &'static str| {
        Request::post("/api/errors?fen=private")
            .header(header::AUTHORIZATION, format!("Bearer {code}"))
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body))
            .unwrap()
    };
    preview
        .api(report(&preview.alice, r#""script""#), StatusCode::NOT_FOUND)
        .await;
    let server = Arc::new(Sink::default());
    let web = Arc::new(Sink::default());
    let reports = Reports {
        web: Some(web.clone()),
        server: Some(server.clone()),
        ..Reports::default()
    };
    preview.app = crate::router(
        &arguments(&path, &["--port", "8134"]),
        reports,
        super::workos::exchange,
    )
    .unwrap();
    preview
        .api(report("invalid", r#""script""#), StatusCode::UNAUTHORIZED)
        .await;
    preview
        .api(
            report(&preview.alice, r#"{"script":"private"}"#),
            StatusCode::BAD_REQUEST,
        )
        .await;
    preview
        .api(
            report(&preview.alice, r#""private""#),
            StatusCode::BAD_REQUEST,
        )
        .await;
    preview
        .api(report(&preview.alice, r#""script""#), StatusCode::OK)
        .await;
    preview
        .api(report(&preview.alice, r#""promise""#), StatusCode::OK)
        .await;
    let id = preview.create_analysis().await;
    let save = || {
        Request::put(format!("/api/analyses/{id}"))
            .header(header::AUTHORIZATION, format!("Bearer {}", preview.alice))
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                r#"{"title":"Private","pgn":"1. e4 {notes} *","version":1}"#,
            ))
            .unwrap()
    };
    preview.api(save(), StatusCode::OK).await;
    preview.api(save(), StatusCode::CONFLICT).await;
    let version = path
        .with_added_extension("analyses")
        .join(hex::encode(Sha256::digest("alice")))
        .join(id.as_str())
        .join("2.json");
    fs::write(version, b"broken test version").unwrap();
    preview.api(save(), StatusCode::INTERNAL_SERVER_ERROR).await;
    let list = Request::head("/api/analyses")
        .header(header::AUTHORIZATION, format!("Bearer {}", preview.alice))
        .body(Body::empty())
        .unwrap();
    assert_eq!(
        preview.app.clone().oneshot(list).await.unwrap().status(),
        StatusCode::OK
    );
    let head = Request::head(format!("/api/analyses/{id}"))
        .header(header::AUTHORIZATION, format!("Bearer {}", preview.alice))
        .body(Body::empty())
        .unwrap();
    assert_eq!(
        preview.app.clone().oneshot(head).await.unwrap().status(),
        StatusCode::INTERNAL_SERVER_ERROR
    );
    let web = web.0.lock().unwrap();
    assert_eq!(web.len(), 2);
    check_event(&web[0], "javascript", "Uncaught web error");
    check_event(&web[1], "javascript", "Unhandled web promise rejection");
    let server = server.0.lock().unwrap();
    assert_eq!(server.len(), 2);
    check_event(&server[0], "native", "Analysis save failed");
    check_event(&server[1], "native", "Analysis read failed");
}

static START: LazyLock<Instant> = LazyLock::new(Instant::now);

thread_local! {
    static ELAPSED: Cell<Duration> = const { Cell::new(Duration::ZERO) };
}

fn clock() -> Instant {
    *START + ELAPSED.get()
}

#[tokio::test]
async fn each_kind_of_web_report_leaves_once_an_hour_for_all_accounts_together() {
    let mut preview = Preview::new();
    let web = Arc::new(Sink::default());
    preview.app = crate::router(
        &arguments(
            &preview.directory.path().join("config.json"),
            &["--port", "8134"],
        ),
        Reports {
            web: Some(web.clone()),
            clock,
            ..Reports::default()
        },
        super::workos::exchange,
    )
    .unwrap();
    let report = |code: &str, body: &'static str| {
        Request::post("/api/errors")
            .header(header::AUTHORIZATION, format!("Bearer {code}"))
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body))
            .unwrap()
    };
    let accept = async |code: &str, body: &'static str, reports: usize| {
        preview.api(report(code, body), StatusCode::OK).await;
        assert_eq!(web.0.lock().unwrap().len(), reports);
    };
    for _ in 0..20 {
        preview
            .api(report("invalid", r#""script""#), StatusCode::UNAUTHORIZED)
            .await;
        preview
            .api(
                report(&preview.alice, r#""private""#),
                StatusCode::BAD_REQUEST,
            )
            .await;
    }
    accept(&preview.alice, r#""script""#, 1).await;
    accept(&preview.bob, r#""script""#, 1).await;
    accept(&preview.bob, r#""promise""#, 2).await;
    accept(&preview.alice, r#""promise""#, 2).await;
    ELAPSED.set(Duration::from_secs(3599));
    accept(&preview.bob, r#""script""#, 2).await;
    ELAPSED.set(Duration::from_hours(1));
    accept(&preview.bob, r#""script""#, 3).await;
    ELAPSED.set(Duration::from_mins(90));
    accept(&preview.alice, r#""script""#, 3).await;
}

#[tokio::test]
async fn a_repeating_server_error_reports_once_an_hour_and_hides_no_other_kind() {
    let mut preview = Preview::new();
    let path = preview.directory.path().join("config.json");
    let server = Arc::new(Sink::default());
    let web = Arc::new(Sink::default());
    preview.app = crate::router(
        &arguments(&path, &["--port", "8134"]),
        Reports {
            server: Some(server.clone()),
            web: Some(web.clone()),
            clock,
        },
        super::workos::exchange,
    )
    .unwrap();
    let id = preview.create_analysis().await;
    let version = path
        .with_added_extension("analyses")
        .join(hex::encode(Sha256::digest("alice")))
        .join(id.as_str())
        .join("1.json");
    fs::write(version, b"broken test version").unwrap();
    let uri = format!("/api/analyses/{id}");
    for _ in 0..3 {
        preview
            .get(&uri, &preview.alice, StatusCode::INTERNAL_SERVER_ERROR)
            .await;
    }
    let save = Request::put(&uri)
        .header(header::AUTHORIZATION, format!("Bearer {}", preview.alice))
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            r#"{"title":"Private","pgn":"1. e4 *","version":1}"#,
        ))
        .unwrap();
    preview.api(save, StatusCode::INTERNAL_SERVER_ERROR).await;
    {
        let server = server.0.lock().unwrap();
        assert_eq!(server.len(), 2);
        check_event(&server[0], "native", "Analysis read failed");
        check_event(&server[1], "native", "Analysis save failed");
    }
    let report = Request::post("/api/errors")
        .header(header::AUTHORIZATION, format!("Bearer {}", preview.alice))
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(r#""script""#))
        .unwrap();
    preview.api(report, StatusCode::OK).await;
    assert_eq!(web.0.lock().unwrap().len(), 1);
    ELAPSED.set(Duration::from_hours(1));
    preview
        .get(&uri, &preview.alice, StatusCode::INTERNAL_SERVER_ERROR)
        .await;
    assert_eq!(server.0.lock().unwrap().len(), 3);
}

pub(super) fn check_event(body: &str, platform: &str, message: &str) {
    let lines: Vec<Value> = body
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    assert_eq!(lines.len(), 3);
    let event = &lines[2];
    let id = event["event_id"]
        .as_str()
        .unwrap()
        .parse::<sentry::types::Uuid>()
        .unwrap();
    assert_eq!(lines[0], json!({"event_id":id.to_string()}));
    assert_eq!(
        lines[1],
        json!({"type":"event","length":body.lines().nth(2).unwrap().len()})
    );
    assert_eq!(event["event_id"].as_str().unwrap().len(), 32);
    assert!(event["timestamp"].is_number());
    let decoded: sentry::protocol::Event<'_> = serde_json::from_value(event.clone()).unwrap();
    assert_eq!(decoded.level, sentry::Level::Error);
    assert_eq!(
        *event,
        json!({
            "event_id":event["event_id"], "timestamp":event["timestamp"],
            "environment":"live", "platform":platform, "message":message
        })
    );
}

#[test]
fn error_reports_require_a_public_eu_destination() {
    use crate::reports::destination;
    assert!(destination("").unwrap().is_none());
    for dsn in [
        "invalid",
        "https://key@o1.ingest.us.sentry.io/123",
        "http://key@o1.ingest.de.sentry.io/123",
        "https://key@o1.ingest.de.sentry.io.invalid/123",
        "https://key:secret@o1.ingest.de.sentry.io/123",
        "https://key@o1.ingest.de.sentry.io/private/123",
    ] {
        assert!(destination(dsn).is_err());
    }
}
