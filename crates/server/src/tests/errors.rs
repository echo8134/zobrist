use std::fs;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::time::sleep;

use super::analyses::PGN;
use super::reports::Sink;
use super::{Preview, arguments};
use crate::reports::Reports;

const ERRORS: &str = "/api/admin/errors";
const HOUR: u64 = 60 * 60;
const DAY: u64 = 24 * HOUR;

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs()
}

fn send(method: &str, path: &str, code: &str, body: &Value) -> Request<Body> {
    Request::builder()
        .method(method)
        .uri(path)
        .header(header::AUTHORIZATION, format!("Bearer {code}"))
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body.to_string()))
        .unwrap()
}

impl Preview {
    fn with_web_errors(&mut self) {
        let config = self.directory.path().join("config.json");
        let reports = Reports {
            web: Some(Arc::new(Sink::default())),
            ..Reports::default()
        };
        self.app = crate::router(
            &arguments(&config, &["--port", "8134"]),
            reports,
            super::workos::exchange,
        )
        .unwrap();
    }
}

#[tokio::test]
async fn an_administrator_sees_what_failed_and_a_restart_forgets_nothing() {
    let mut preview = Preview::administered(&json!({}));
    let nothing = json!({"sentry":false,"errors":[]});
    assert_eq!(
        preview.get(ERRORS, &preview.alice, StatusCode::OK).await,
        nothing
    );
    let id = preview.create_analysis().await;
    let path = format!("/api/analyses/{id}");
    preview
        .get(
            "/api/analyses/unknown",
            &preview.alice,
            StatusCode::NOT_FOUND,
        )
        .await;
    let version = preview
        .directory
        .path()
        .join("config.json.analyses")
        .join(hex::encode(Sha256::digest("alice")))
        .join(&id)
        .join("1.json");
    fs::write(version, "damaged").unwrap();
    let before = now() / HOUR * HOUR;
    preview
        .get(&path, &preview.alice, StatusCode::INTERNAL_SERVER_ERROR)
        .await;
    let draft = json!({"title":"Private","pgn":PGN,"version":1});
    preview
        .api(
            send("PUT", &path, &preview.alice, &draft),
            StatusCode::INTERNAL_SERVER_ERROR,
        )
        .await;

    preview.configure(&json!({}));
    let page = preview.get(ERRORS, &preview.alice, StatusCode::OK).await;
    let times = [&page["errors"][0]["last"], &page["errors"][1]["last"]];
    for time in times {
        let time = time.as_u64().unwrap();
        assert!((before..=now()).contains(&time));
        assert_eq!(time % HOUR, 0);
    }
    assert_eq!(
        page,
        json!({"sentry":false,"errors":[
            {"kind":"analysisRead","week":1,"count":1,"first":times[0],"last":times[0]},
            {"kind":"analysisSave","week":1,"count":1,"first":times[1],"last":times[1]}
        ]})
    );
    assert_eq!(
        preview
            .get(ERRORS, &preview.bob, StatusCode::FORBIDDEN)
            .await,
        json!({"error":"Only for administrators."})
    );
}

#[tokio::test]
async fn an_error_of_the_web_page_counts_only_when_it_is_a_known_one() {
    let mut preview = Preview::administered(&json!({}));
    preview.with_web_errors();
    for (kind, status) in [
        ("script", StatusCode::OK),
        ("promise", StatusCode::OK),
        ("private", StatusCode::BAD_REQUEST),
    ] {
        preview
            .api(
                send("POST", "/api/errors", &preview.bob, &json!(kind)),
                status,
            )
            .await;
    }
    let page = preview.get(ERRORS, &preview.alice, StatusCode::OK).await;
    let [first, last] = ["first", "last"].map(|time| &page["errors"][0][time]);
    assert_eq!(
        page,
        json!({"sentry":true,"errors":[
            {"kind":"browser","week":2,"count":2,"first":first,"last":last}
        ]})
    );
}

#[tokio::test(start_paused = true)]
async fn an_error_that_repeats_is_on_disk_within_a_minute() {
    let mut preview = Preview::administered(&json!({}));
    preview.with_web_errors();
    for _ in 0..3 {
        let request = send("POST", "/api/errors", &preview.bob, &json!("script"));
        preview.api(request, StatusCode::OK).await;
    }
    sleep(Duration::from_secs(61)).await;
    preview.configure(&json!({}));
    let page = preview.get(ERRORS, &preview.alice, StatusCode::OK).await;
    assert_eq!(page["errors"][0]["count"], 3);
}

#[tokio::test]
async fn errors_count_for_a_week_and_go_after_ninety_days() {
    let mut preview = Preview::administered(&json!({}));
    let today = now() / DAY;
    let on = |age: u64, count: u64| {
        let time = (today - age) * DAY;
        json!({"request":{"count":count,"first":time,"last":time + 60}})
    };
    let folder = preview.directory.path().join("config.json.analyses");
    fs::create_dir_all(&folder).unwrap();
    let days = json!({
        (today - 90).to_string(): on(90, 1000),
        (today - 89).to_string(): on(89, 100),
        (today - 7).to_string(): on(7, 10),
        (today - 6).to_string(): on(6, 1)
    });
    fs::write(folder.join("errors.json"), days.to_string()).unwrap();
    preview.configure(&json!({}));
    assert_eq!(
        preview.get(ERRORS, &preview.alice, StatusCode::OK).await["errors"],
        json!([{
            "kind":"request","week":1,"count":111,
            "first":(today - 89) * DAY,"last":(today - 6) * DAY + 60
        }])
    );
    let kept: Value =
        serde_json::from_slice(&fs::read(folder.join("errors.json")).unwrap()).unwrap();
    let kept: Vec<&String> = kept.as_object().unwrap().keys().collect();
    assert_eq!(
        kept,
        [89, 7, 6].map(|age| (today - age).to_string()).each_ref()
    );

    fs::write(folder.join("errors.json"), "damaged").unwrap();
    preview.configure(&json!({}));
    assert_eq!(
        preview.get(ERRORS, &preview.alice, StatusCode::OK).await["errors"],
        json!([])
    );
}
