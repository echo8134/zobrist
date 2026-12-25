use std::collections::HashSet;
use std::fs;
use std::io::{Read as _, Write as _};
use std::net::TcpStream;
use std::path::PathBuf;
use std::thread;
use std::time::Duration;

use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::net::TcpListener;
use tokio::task::spawn_blocking;

use super::Preview;
use super::analyses::LIST;
use super::storage::ONE;
use crate::storage::{Decision, Limits, SignUp, SignUpMethod, SignedUp, Storage};

const ACCOUNTS: &str = "/api/admin/accounts";

fn active() -> Value {
    json!({"state":"active","storageBytes":8192})
}

fn blocked() -> Value {
    json!({"state":"blocked","storageBytes":8192})
}

fn agreed() -> Value {
    json!({"log":"yes","topics":false,"text":1})
}

/// Everybody in these tests signs up with the address same@example.test.
fn with_sign_in() -> Preview {
    Preview::administered(&json!({
        "workos":{"clientId":"client_preview"},
        "storage":{"totalBytes":24576,"accountBytes":8192},
        "activity":true
    }))
}

impl Preview {
    async fn decide_on(&self, method: &str, id: &str, body: &Value, status: StatusCode) -> Value {
        let request = Request::builder()
            .method(method)
            .uri(format!("{ACCOUNTS}/{id}"))
            .header(header::AUTHORIZATION, format!("Bearer {}", self.alice))
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body.to_string()))
            .unwrap();
        self.api(request, status).await
    }

    async fn delete(&self, id: &str, status: StatusCode) -> Value {
        self.decide_on("DELETE", id, &Value::Null, status).await
    }

    fn folder_of(&self, id: &str) -> PathBuf {
        self.directory
            .path()
            .join("config.json.analyses")
            .join(hex::encode(Sha256::digest(id)))
    }
}

#[tokio::test]
async fn a_deleted_account_leaves_nothing_but_its_id_in_the_log() {
    let mut preview = with_sign_in();
    let before = preview.get(ACCOUNTS, &preview.alice, StatusCode::OK).await;
    let browser = preview.login("One").await;
    preview
        .decide_on("PUT", ONE, &active(), StatusCode::OK)
        .await;
    preview.api(browser.save("English"), StatusCode::OK).await;
    let entry = json!({"time":1000,"kind":"clicked","button":"flip-board","count":1});
    let batch = "5b0c7a52-3f5e-4c1b-9a53-0f6f0f3f8f11";
    for (method, path, body) in [
        ("POST", "/api/feedback", json!({"text":"Hello","app":"web"})),
        (
            "POST",
            "/api/sync/training",
            json!({"entries":[{"id":"result-000000001","body":{}}]}),
        ),
        ("PUT", "/api/activity/settings", agreed()),
        (
            "POST",
            "/api/activity",
            json!({"batch":batch,"app":"web","sent":1000,"entries":[entry]}),
        ),
    ] {
        let mut request = browser.get(path);
        *request.method_mut() = method.parse().unwrap();
        let json = "application/json".parse().unwrap();
        request.headers_mut().insert(header::CONTENT_TYPE, json);
        *request.body_mut() = Body::from(body.to_string());
        preview.api(request, StatusCode::OK).await;
    }
    let used = |preview: &Preview| -> usize {
        let days = preview
            .directory
            .path()
            .join("config.json.analyses/activity");
        fs::read_dir(days)
            .unwrap()
            .map(|day| fs::read_dir(day.unwrap().path()).unwrap().count())
            .sum()
    };
    assert_eq!(used(&preview), 1);
    preview
        .decide_on("PUT", ONE, &blocked(), StatusCode::OK)
        .await;

    assert_eq!(preview.delete(ONE, StatusCode::OK).await, before);
    assert!(!preview.folder_of(ONE).exists());
    assert_eq!(used(&preview), 0);
    preview
        .api(browser.get("/api/me"), StatusCode::UNAUTHORIZED)
        .await;
    preview.configure(&json!({}));
    assert_eq!(
        preview.get(ACCOUNTS, &preview.alice, StatusCode::OK).await,
        before
    );
    let feedback = preview
        .get("/api/admin/feedback", &preview.alice, StatusCode::OK)
        .await;
    assert_eq!(feedback, json!({"items":[]}));
    let log = preview
        .get("/api/admin/log", &preview.alice, StatusCode::OK)
        .await;
    let time = &log["entries"][0]["time"];
    assert_eq!(
        log["entries"][0],
        json!({"time":time,"by":"alice","kind":"deleted","account":ONE})
    );
    assert_eq!(log["people"], json!([{"id":"alice","name":"Alice"}]));
}

#[tokio::test]
async fn the_log_forgets_the_address_that_an_administrator_entered() {
    let preview = with_sign_in();
    for email in ["same@example.test", "other@example.test"] {
        let body = json!({"email":email,"storageBytes":0});
        let request = Request::post(ACCOUNTS)
            .header(header::AUTHORIZATION, format!("Bearer {}", preview.alice))
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body.to_string()))
            .unwrap();
        preview.api(request, StatusCode::OK).await;
    }
    let days = preview.directory.path().join("config.json.analyses/log");
    let day = fs::read_dir(&days).unwrap().next().unwrap().unwrap().path();
    let mut damaged = fs::read_to_string(&day).unwrap();
    damaged.push_str("\n{\"time\":");
    fs::write(&day, &damaged).unwrap();
    preview.login("One").await;
    preview
        .decide_on("PUT", ONE, &blocked(), StatusCode::OK)
        .await;
    preview.delete(ONE, StatusCode::OK).await;

    let log = preview
        .get("/api/admin/log", &preview.alice, StatusCode::OK)
        .await;
    let entries: Vec<_> = log["entries"]
        .as_array()
        .unwrap()
        .iter()
        .map(|entry| (entry["kind"].as_str().unwrap(), &entry["email"]))
        .collect();
    assert_eq!(
        entries,
        [
            ("deleted", &Value::Null),
            ("blocked", &Value::Null),
            ("signedUp", &Value::Null),
            ("invited", &json!("other@example.test")),
            ("invited", &json!(ONE)),
        ]
    );
    let stored = fs::read_to_string(&day).unwrap();
    assert!(!stored.contains("same@example.test"));
    assert!(stored.contains("\n{\"time\":\n"));
}

#[tokio::test]
async fn whoever_signs_in_after_the_deletion_starts_anew() {
    let preview = with_sign_in();
    let old = preview.login("One").await;
    preview
        .decide_on("PUT", ONE, &active(), StatusCode::OK)
        .await;
    preview.api(old.save("English"), StatusCode::OK).await;
    let request = Request::put(format!("/api/admin/engine/accounts/{ONE}"))
        .header(header::AUTHORIZATION, format!("Bearer {}", preview.alice))
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(json!({"seconds":3600}).to_string()))
        .unwrap();
    let hours = preview.api(request, StatusCode::OK).await;
    assert_eq!(hours["accounts"][ONE]["seconds"], 3600);
    preview
        .decide_on("PUT", ONE, &blocked(), StatusCode::OK)
        .await;
    preview.delete(ONE, StatusCode::OK).await;
    let hours = preview
        .get("/api/admin/engine", &preview.alice, StatusCode::OK)
        .await;
    assert_eq!(hours["accounts"], json!({}));

    let new = preview.login("One").await;
    let profile = preview.api(new.get("/api/me"), StatusCode::OK).await;
    assert_eq!(profile["state"], "waiting");
    assert_eq!(profile["usedBytes"], 0);
    preview
        .api(old.get("/api/me"), StatusCode::UNAUTHORIZED)
        .await;
    preview
        .decide_on("PUT", ONE, &active(), StatusCode::OK)
        .await;
    let library = preview.api(new.get(LIST), StatusCode::OK).await;
    assert_eq!(library, json!({"items":[]}));
}

#[tokio::test]
async fn only_an_administrator_deletes_and_only_a_blocked_account_that_no_configuration_names() {
    let preview = with_sign_in();
    preview.login("One").await;
    let request = Request::delete(format!("{ACCOUNTS}/{ONE}"))
        .header(header::AUTHORIZATION, format!("Bearer {}", preview.bob))
        .body(Body::empty())
        .unwrap();
    assert_eq!(
        preview.api(request, StatusCode::FORBIDDEN).await,
        json!({"error":"Only for administrators."})
    );
    preview
        .decide_on("PUT", "bob", &blocked(), StatusCode::OK)
        .await;
    let block = "Block the account before you delete it.";
    for (id, status, error) in [
        (ONE, StatusCode::CONFLICT, block),
        ("alice", StatusCode::CONFLICT, block),
        (
            "bob",
            StatusCode::CONFLICT,
            "The configuration of the server names this account. Remove it there first.",
        ),
        ("nobody", StatusCode::NOT_FOUND, "Account not found."),
    ] {
        assert_eq!(preview.delete(id, status).await, json!({"error":error}));
    }
    assert!(preview.folder_of(ONE).exists());
    assert!(preview.folder_of("bob").exists());
}

#[tokio::test]
async fn a_request_that_was_on_its_way_leaves_nothing_behind() {
    let preview = with_sign_in();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(axum::serve(listener, preview.app.clone()).into_future());
    for (method, path, body) in [
        ("POST", "/api/feedback", json!({"text":"Hello","app":"web"})),
        ("POST", LIST, json!({"title":"English","pgn":"1. c4 *"})),
        ("PUT", "/api/activity/settings", agreed()),
        ("PUT", "/api/sync/training", json!({"saving":false})),
    ] {
        let browser = preview.login("One").await;
        preview
            .decide_on("PUT", ONE, &active(), StatusCode::OK)
            .await;
        let body = body.to_string();
        let headers: String = browser
            .get(path)
            .headers()
            .iter()
            .flat_map(|(name, value)| [name.as_str(), ": ", value.to_str().unwrap(), "\r\n"])
            .collect();
        let head = format!(
            "{method} {path} HTTP/1.1\r\n{headers}Content-Type: application/json\r\n\
             Content-Length: {}\r\nExpect: 100-continue\r\nConnection: close\r\n\r\n",
            body.len()
        );
        // The server asks for the body once it has let the account in.
        let mut stream = spawn_blocking(move || {
            let mut stream = TcpStream::connect(address).unwrap();
            stream.write_all(head.as_bytes()).unwrap();
            let mut answer = [0; 25];
            stream.read_exact(&mut answer).unwrap();
            assert_eq!(&answer, b"HTTP/1.1 100 Continue\r\n\r\n");
            stream
        })
        .await
        .unwrap();
        preview
            .decide_on("PUT", ONE, &blocked(), StatusCode::OK)
            .await;
        preview.delete(ONE, StatusCode::OK).await;
        let answer = spawn_blocking(move || {
            stream.write_all(body.as_bytes()).unwrap();
            let mut answer = String::new();
            stream.read_to_string(&mut answer).unwrap();
            answer
        })
        .await
        .unwrap();
        assert!(!answer.starts_with("HTTP/1.1 200"), "{path}: {answer}");
        assert!(!preview.folder_of(ONE).exists(), "{path}");
    }
}

#[test]
fn a_deletion_waits_for_a_save_that_has_begun() {
    let directory = tempfile::tempdir().unwrap();
    let storage = Storage::open(
        directory.path().join("accounts"),
        Limits::default(),
        SignUp::Open,
        HashSet::new(),
    )
    .unwrap();
    let signed_up = SignedUp {
        time: 1,
        method: SignUpMethod::Email,
    };
    storage
        .sign_in("one", "One", "one@example.test", signed_up)
        .unwrap();
    let blocked = Decision::Blocked {
        storage_bytes: Some(8192),
    };
    assert!(storage.decide("alice", "one", blocked).is_ok());

    let writing = storage.writing();
    let space = storage.reserve("one", 1).unwrap();
    let deletion = thread::spawn({
        let storage = storage.clone();
        move || storage.remove("alice", "one", || Ok(())).is_ok()
    });
    thread::sleep(Duration::from_millis(100));
    fs::create_dir_all(storage.folder("one").join("analysis")).unwrap();
    space.keep();
    drop(writing);
    assert!(deletion.join().unwrap());
    assert!(!storage.folder("one").exists());
}
