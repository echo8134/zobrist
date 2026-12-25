use std::collections::HashSet;
use std::fs;
use std::io::{Read as _, Write as _};
use std::net::TcpStream;
use std::path::PathBuf;
use std::thread;
use std::time::Duration;

use axum::Extension;
use axum::body::{Body, to_bytes};
use axum::http::{Request, StatusCode, header};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tempfile::TempDir;
use tokio::net::TcpListener;
use tokio::runtime::Handle;
use tokio::task::spawn_blocking;
use tokio::time::sleep;
use tower::ServiceExt;

use super::analyses::LIST;
use super::storage::ONE;
use super::{Preview, arguments, workos};
use crate::User;
use crate::engine::{self, Remote};
use crate::reports::Reports;
use crate::storage::{Decision, Limits, SignUp, SignUpMethod, SignedUp, Storage};
use crate::workos::{Failure, now};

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
    async fn on_account(&self, method: &str, id: &str, body: &Value, status: StatusCode) -> Value {
        let path = format!("{ACCOUNTS}/{id}");
        let request = Self::with_body(method, &path, &self.alice, body);
        self.api(request, status).await
    }

    async fn allow_an_hour(&self) {
        let path = format!("/api/admin/engine/accounts/{ONE}");
        let request = Self::with_body(
            "POST",
            &path,
            &self.alice,
            &json!({"seconds":3600,"revision":0}),
        );
        let hours = self.api(request, StatusCode::OK).await;
        assert_eq!(hours["accounts"][ONE]["secondsLeft"], 3600);
    }

    async fn delete(&self, id: &str, status: StatusCode) -> Value {
        self.on_account("DELETE", id, &Value::Null, status).await
    }

    fn folder_of(&self, id: &str) -> PathBuf {
        self.data().join(hex::encode(Sha256::digest(id)))
    }

    /// The kind of each entry in the log, the newest first, with the address or ID in it.
    async fn addresses_in_log(&self) -> Vec<Value> {
        let log = self
            .get("/api/admin/log", &self.alice, StatusCode::OK)
            .await;
        log["entries"]
            .as_array()
            .unwrap()
            .iter()
            .map(|entry| json!([entry["kind"], entry["email"]]))
            .collect()
    }

    async fn invite_both(&self) {
        for email in ["same@example.test", "other@example.test"] {
            let body = json!({"email":email,"storageBytes":0});
            let request = Self::with_body("POST", ACCOUNTS, &self.alice, &body);
            self.api(request, StatusCode::OK).await;
        }
    }
}

#[tokio::test]
async fn a_deleted_account_leaves_nothing_but_its_id_in_the_log() {
    let mut preview = with_sign_in();
    let before = preview.get(ACCOUNTS, &preview.alice, StatusCode::OK).await;
    let browser = preview.login("One").await;
    preview
        .on_account("PUT", ONE, &active(), StatusCode::OK)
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
        fs::read_dir(preview.data().join("activity"))
            .unwrap()
            .map(|day| fs::read_dir(day.unwrap().path()).unwrap().count())
            .sum()
    };
    assert_eq!(used(&preview), 1);
    preview
        .on_account("PUT", ONE, &blocked(), StatusCode::OK)
        .await;

    assert_eq!(preview.delete(ONE, StatusCode::OK).await, before);
    assert!(!preview.folder_of(ONE).exists());
    let deleted = fs::read_dir(preview.data().join("deleted")).unwrap();
    assert_eq!(deleted.count(), 0);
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
        .get("/api/admin/cases", &preview.alice, StatusCode::OK)
        .await;
    assert_eq!(feedback, json!({"cases":[]}));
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
    preview.invite_both().await;
    let days = preview.data().join("log");
    let day = fs::read_dir(&days).unwrap().next().unwrap().unwrap().path();
    let mut damaged = fs::read_to_string(&day).unwrap();
    damaged.push_str("\n{\"time\":");
    fs::write(&day, &damaged).unwrap();
    preview.login("One").await;
    preview
        .on_account("PUT", ONE, &blocked(), StatusCode::OK)
        .await;
    preview.delete(ONE, StatusCode::OK).await;

    assert_eq!(
        preview.addresses_in_log().await,
        [
            json!(["deleted", null]),
            json!(["blocked", null]),
            json!(["signedUp", null]),
            json!(["invited", "other@example.test"]),
            json!(["invited", ONE]),
        ]
    );
    let stored = fs::read_to_string(&day).unwrap();
    assert!(!stored.contains("same@example.test"));
    assert!(stored.contains("\n{\"time\":\n"));
}

#[tokio::test]
async fn the_log_forgets_an_address_once_its_account_has_another() {
    let mut preview = with_sign_in();
    preview.login("One").await;
    let record = preview.folder_of(ONE).join("account.json");
    let earlier = fs::read_to_string(&record)
        .unwrap()
        .replace("same@example.test", "Other@example.test");
    fs::write(&record, earlier).unwrap();
    // Nobody can invite the address of an account, so this entry is older than the account.
    let day = now() / (24 * 60 * 60);
    let invited = json!({"time":now(),"by":"alice","kind":"invited",
                         "email":"other@example.test","storageBytes":0});
    let path = preview.data().join(format!("log/{day}.jsonl"));
    let entries = fs::read_to_string(&path).unwrap();
    fs::write(&path, format!("\n{invited}{entries}")).unwrap();
    preview.configure(&json!({}));

    preview.login("One").await;
    assert_eq!(
        preview.addresses_in_log().await,
        [
            json!(["signedIn", null]),
            json!(["signedUp", null]),
            json!(["invited", ONE]),
        ]
    );
}

#[tokio::test]
async fn whoever_signs_in_after_the_deletion_starts_anew() {
    let preview = with_sign_in();
    let old = preview.login("One").await;
    preview
        .on_account("PUT", ONE, &active(), StatusCode::OK)
        .await;
    preview.api(old.save("English"), StatusCode::OK).await;
    preview.allow_an_hour().await;
    preview
        .on_account("PUT", ONE, &blocked(), StatusCode::OK)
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
        .on_account("PUT", ONE, &active(), StatusCode::OK)
        .await;
    let library = preview.api(new.get(LIST), StatusCode::OK).await;
    assert_eq!(library, json!({"items":[]}));
}

/// Answers as the service does, but takes its time for a code that ends in `Late`.
fn exchange_late(request: &Value) -> Result<Vec<u8>, Failure> {
    let mut request = request.clone();
    if let Some(code) = request["code"].as_str().unwrap().strip_suffix("Late") {
        let code = code.to_owned();
        thread::sleep(Duration::from_millis(300));
        request["code"] = code.into();
    }
    workos::exchange(&request)
}

#[tokio::test]
async fn a_sign_in_that_was_on_its_way_revives_no_session_of_the_deleted_account() {
    let mut preview = with_sign_in();
    let config = preview.directory.path().join("config.json");
    let options = arguments(&config, &["--port", "8134"]);
    preview.app = crate::router(&options, Reports::default(), exchange_late).unwrap();
    let old = preview.login("One").await;
    preview
        .on_account("PUT", ONE, &blocked(), StatusCode::OK)
        .await;
    let (new, ()) = tokio::join!(preview.login("OneLate"), async {
        sleep(Duration::from_millis(100)).await;
        preview.delete(ONE, StatusCode::OK).await;
    });
    let profile = preview.api(new.get("/api/me"), StatusCode::OK).await;
    assert_eq!(profile["state"], "waiting");
    preview
        .api(old.get("/api/me"), StatusCode::UNAUTHORIZED)
        .await;
}

#[tokio::test]
async fn an_account_stays_until_everything_else_about_it_is_gone() {
    let mut preview = with_sign_in();
    preview.login("One").await;
    preview.allow_an_hour().await;
    preview
        .on_account("PUT", ONE, &blocked(), StatusCode::OK)
        .await;
    let register = preview.get(ACCOUNTS, &preview.alice, StatusCode::OK).await;
    let hours = preview.data().join("engine.json");
    let intact = fs::read(&hours).unwrap();
    fs::write(&hours, "{").unwrap();
    preview.configure(&json!({}));
    assert_eq!(
        preview.delete(ONE, StatusCode::INTERNAL_SERVER_ERROR).await,
        json!({"error":"Cannot change the account."})
    );
    assert_eq!(
        preview.get(ACCOUNTS, &preview.alice, StatusCode::OK).await,
        register
    );
    fs::write(&hours, intact).unwrap();
    preview.configure(&json!({}));
    preview.delete(ONE, StatusCode::OK).await;
    assert!(!preview.folder_of(ONE).exists());
}

#[tokio::test]
async fn files_that_a_stopped_deletion_left_go_at_the_next_start() {
    let mut preview = with_sign_in();
    let left = preview.data().join("deleted/.tmpA1b2C3/account");
    fs::create_dir_all(&left).unwrap();
    fs::write(left.join("account.json"), "{}").unwrap();
    preview.configure(&json!({}));
    assert!(!preview.data().join("deleted").exists());
}

#[tokio::test]
async fn an_account_that_was_blocked_before_it_became_an_administrator_stays() {
    let mut preview = with_sign_in();
    preview.login("One").await;
    preview
        .on_account("PUT", ONE, &blocked(), StatusCode::OK)
        .await;
    preview.configure(&json!({
        "workos":{"clientId":"client_preview","administrators":["user_One"]}
    }));
    assert_eq!(
        preview.delete(ONE, StatusCode::CONFLICT).await,
        json!({"error":"An administrator cannot be blocked or deleted here."})
    );
    assert!(preview.folder_of(ONE).exists());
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
        .on_account("PUT", "bob", &blocked(), StatusCode::OK)
        .await;
    let block = "Block the account before you delete it.";
    for (id, status, error) in [
        (ONE, StatusCode::CONFLICT, block),
        (
            "alice",
            StatusCode::CONFLICT,
            "An administrator cannot be blocked or deleted here.",
        ),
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
            .on_account("PUT", ONE, &active(), StatusCode::OK)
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
            .on_account("PUT", ONE, &blocked(), StatusCode::OK)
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

/// The account "one" is blocked and stores a file of one block.
fn with_a_blocked_account() -> (TempDir, Storage) {
    let directory = tempfile::tempdir().unwrap();
    let storage = Storage::open(
        directory.path().join("accounts"),
        Limits::default(),
        SignUp::Open,
        HashSet::from(["alice".to_owned()]),
    )
    .unwrap();
    sign_in(&storage);
    fs::write(storage.folder("one").join("game"), "1. c4 *").unwrap();
    let blocked = Decision::Blocked {
        storage_bytes: Some(8192),
    };
    assert!(storage.decide("alice", "one", blocked).is_ok());
    (directory, storage)
}

fn sign_in(storage: &Storage) {
    let signed_up = SignedUp {
        time: 1,
        method: SignUpMethod::Email,
    };
    storage
        .sign_in("one", "One", "one@example.test", signed_up)
        .unwrap();
}

#[test]
fn a_deletion_waits_for_a_save_that_has_begun() {
    let (_directory, storage) = with_a_blocked_account();
    let saving = storage.saving();
    let space = storage.reserve("one", 1).unwrap();
    let deletion = thread::spawn({
        let storage = storage.clone();
        move || storage.remove("alice", "one", || Ok(())).is_ok()
    });
    thread::sleep(Duration::from_millis(100));
    fs::create_dir_all(storage.folder("one").join("analysis")).unwrap();
    space.keep();
    drop(saving);
    assert!(deletion.join().unwrap());
    assert!(!storage.folder("one").exists());
}

#[test]
fn whoever_signs_in_during_the_deletion_has_nothing_stored() {
    let (_directory, storage) = with_a_blocked_account();
    let mut new = None;
    let deletion = storage.remove("alice", "one", || {
        new = Some(thread::spawn({
            let storage = storage.clone();
            move || sign_in(&storage)
        }));
        thread::sleep(Duration::from_millis(100));
        Ok(())
    });
    assert!(deletion.is_ok());
    new.unwrap().join().unwrap();
    let account = serde_json::to_value(storage.account("one").unwrap()).unwrap();
    assert_eq!(account["usedBytes"], 0);
}

#[tokio::test]
async fn nobody_gives_engine_hours_to_an_account_that_is_being_deleted() {
    let (directory, storage) = with_a_blocked_account();
    let remote = Remote::open(storage.clone(), directory.path().join("engine.sock"));
    let alice = User {
        id: "alice".to_owned(),
        name: "Alice".to_owned(),
        collections: Vec::new(),
    };
    let app = engine::routes(remote.clone(), storage.clone()).layer(Extension(alice));
    let allow = Request::post("/admin/engine/accounts/one")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(r#"{"seconds":3600,"revision":0}"#))
        .unwrap();
    let mut allowed = None;
    let runtime = Handle::current();
    let deletion = spawn_blocking(move || {
        let deletion = storage.remove("alice", "one", || {
            assert!(remote.forget("one").is_ok());
            allowed = Some(runtime.spawn(app.clone().oneshot(allow)));
            thread::sleep(Duration::from_millis(100));
            Ok(())
        });
        assert!(deletion.is_ok());
        (allowed.unwrap(), app)
    });
    let (allowed, app) = deletion.await.unwrap();
    let status = allowed.await.unwrap().unwrap().status();
    assert_eq!(status, StatusCode::NOT_FOUND);
    let overview = Request::get("/admin/engine").body(Body::empty()).unwrap();
    let hours = app.oneshot(overview).await.unwrap().into_body();
    let hours = to_bytes(hours, usize::MAX).await.unwrap();
    let hours: Value = serde_json::from_slice(&hours).unwrap();
    assert_eq!(hours["accounts"], json!({}));
}
