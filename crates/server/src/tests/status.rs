use std::time::{SystemTime, UNIX_EPOCH};

use axum::http::StatusCode;
use serde_json::json;

use super::Preview;

const SERVER: &str = "/api/admin/server";

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs()
}

#[tokio::test]
async fn an_administrator_sees_the_state_of_the_server_and_nobody_else_does() {
    let before = now();
    let preview = Preview::administered(&json!({}));
    let status = preview.get(SERVER, &preview.alice, StatusCode::OK).await;
    assert_eq!(status["version"], env!("CARGO_PKG_VERSION"));
    let started = status["started"].as_u64().unwrap();
    assert!((before..=now()).contains(&started));
    if cfg!(target_os = "linux") {
        // This program alone needs more than 1 MB and less than 100 GB.
        let memory = status["memoryBytes"].as_u64().unwrap();
        assert!((1_000_000..100_000_000_000).contains(&memory), "{memory}");
    }
    if cfg!(unix) {
        let free = status["disk"]["freeBytes"].as_u64().unwrap();
        let total = status["disk"]["totalBytes"].as_u64().unwrap();
        assert!(total > 1_000_000 && free <= total, "{free} of {total}");
    }
    assert_eq!(
        preview
            .get(SERVER, &preview.bob, StatusCode::FORBIDDEN)
            .await,
        json!({"error":"Only for administrators."})
    );
}
