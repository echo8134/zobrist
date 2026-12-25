use std::fs;
use std::path::PathBuf;
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use serde_json::{Value, json};

use super::Preview;
use super::storage::ONE;

const LOG: &str = "/api/admin/log";

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs()
}

impl Preview {
    async fn log(&self) -> Value {
        self.get(LOG, &self.alice, StatusCode::OK).await
    }

    /// The entries without their times, newest first.
    pub(super) async fn logged(&self) -> Vec<Value> {
        let mut entries = self.log().await["entries"].as_array().unwrap().clone();
        for entry in &mut entries {
            entry.as_object_mut().unwrap().remove("time").unwrap();
        }
        entries
    }

    async fn put_standing(&self, id: &str, standing: &Value, status: StatusCode) {
        let request = Request::put(format!("/api/admin/accounts/{id}"))
            .header(header::AUTHORIZATION, format!("Bearer {}", self.alice))
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(standing.to_string()))
            .unwrap();
        self.api(request, status).await;
    }

    pub(super) fn log_folder(&self) -> PathBuf {
        self.directory
            .path()
            .join("config.json.analyses")
            .join("log")
    }
}

fn with_sign_in() -> Preview {
    Preview::administered(&json!({"workos":{"clientId":"client_preview"},"signUp":"approval"}))
}

#[tokio::test]
async fn the_log_shows_sign_ins_and_decisions_newest_first() {
    let mut preview = with_sign_in();
    let start = now();
    assert_eq!(
        preview.log().await,
        json!({"entries":[],"people":[],"more":false})
    );

    preview.login("One").await;
    for (state, bytes) in [
        ("active", 4096),
        ("active", 4096),
        ("active", 8192),
        ("blocked", 8192),
        ("active", 8192),
    ] {
        let standing = json!({"state":state,"storageBytes":bytes});
        preview.put_standing(ONE, &standing, StatusCode::OK).await;
    }
    preview.login("One").await;

    let expected = [
        json!({"by":ONE,"kind":"signedIn"}),
        json!({"by":"alice","kind":"activated","account":ONE,"storageBytes":8192}),
        json!({"by":"alice","kind":"blocked","account":ONE}),
        json!({"by":"alice","kind":"storageChanged","account":ONE,"storageBytes":8192}),
        json!({"by":"alice","kind":"activated","account":ONE,"storageBytes":4096}),
        json!({"by":ONE,"kind":"signedUp"}),
    ];
    assert_eq!(preview.logged().await, expected);
    let log = preview.log().await;
    assert_eq!(
        log["people"],
        json!([
            {"id":"alice","name":"Alice"},
            {"id":ONE,"name":"Alice","email":"same@example.test"}
        ])
    );
    assert_eq!(log["more"], false);
    for entry in log["entries"].as_array().unwrap() {
        let time = entry["time"].as_u64().unwrap();
        assert!((start..=now()).contains(&time));
    }

    preview.configure(&json!({}));
    assert_eq!(preview.logged().await, expected);
    assert_eq!(
        preview.get(LOG, &preview.bob, StatusCode::FORBIDDEN).await,
        json!({"error":"Only for administrators."})
    );
}

#[tokio::test]
async fn refused_decisions_leave_no_entry() {
    let preview = with_sign_in();
    let blocked = json!({"state":"blocked","storageBytes":0});
    preview
        .put_standing("alice", &blocked, StatusCode::CONFLICT)
        .await;
    preview
        .put_standing("nobody", &blocked, StatusCode::NOT_FOUND)
        .await;
    assert_eq!(preview.logged().await, Vec::<Value>::new());
}

#[tokio::test]
async fn entries_stay_for_ninety_days_and_a_cut_off_entry_hides_only_itself() {
    let preview = with_sign_in();
    let folder = preview.log_folder();
    fs::create_dir_all(&folder).unwrap();
    let today = now() / 86_400;
    let entry = |by: &str, days: u64| {
        let time = (today - days) * 86_400;
        format!("\n{}", json!({"time":time,"by":by,"kind":"signedIn"}))
    };
    fs::write(
        folder.join(format!("{}.jsonl", today - 91)),
        entry("alice", 91),
    )
    .unwrap();
    fs::write(
        folder.join(format!("{}.jsonl", today - 90)),
        entry("bob", 90),
    )
    .unwrap();
    fs::write(
        folder.join(format!("{today}.jsonl")),
        format!("{}\n{{\"time\":1,\"by\":\"al", entry("alice", 0)),
    )
    .unwrap();

    preview.login("One").await;
    assert_eq!(
        preview.logged().await,
        [
            json!({"by":ONE,"kind":"signedUp"}),
            json!({"by":"alice","kind":"signedIn"}),
            json!({"by":"bob","kind":"signedIn"}),
        ]
    );
    assert_eq!(
        preview.log().await["warning"],
        "Some entries are hidden because they are damaged."
    );
    assert!(!folder.join(format!("{}.jsonl", today - 91)).exists());
}

#[tokio::test]
async fn old_entries_go_without_a_new_one() {
    let mut preview = with_sign_in();
    let folder = preview.log_folder();
    fs::create_dir_all(&folder).unwrap();
    let day = now() / 86_400 - 91;
    let old = folder.join(format!("{day}.jsonl"));
    let entry = json!({"time":day * 86_400,"by":"bob","kind":"signedIn"});
    fs::write(&old, format!("\n{entry}")).unwrap();
    assert_eq!(preview.logged().await, Vec::<Value>::new());
    assert!(!old.exists());

    fs::write(&old, format!("\n{entry}")).unwrap();
    preview.configure(&json!({}));
    for _ in 0..100 {
        if old.exists() {
            thread::sleep(Duration::from_millis(50));
        }
    }
    assert!(!old.exists());
}

#[tokio::test]
async fn the_log_shows_the_thousand_newest_entries_and_says_that_there_are_more() {
    let preview = with_sign_in();
    let folder = preview.log_folder();
    fs::create_dir_all(&folder).unwrap();
    let today = now() / 86_400;
    let line = |by: &str| format!("\n{}", json!({"time":1,"by":by,"kind":"signedIn"}));
    fs::write(
        folder.join(format!("{}.jsonl", today - 1)),
        format!("{}{}", line("alice"), line("bob").repeat(999)),
    )
    .unwrap();
    let log = preview.log().await;
    assert_eq!(log["entries"].as_array().unwrap().len(), 1000);
    assert_eq!(log["more"], false);

    preview.login("One").await;
    let log = preview.log().await;
    assert_eq!(log["entries"].as_array().unwrap().len(), 1000);
    assert_eq!(log["entries"][0]["by"], ONE);
    assert_eq!(log["entries"][999]["by"], "bob");
    assert_eq!(log["more"], true);
}

#[tokio::test]
async fn an_account_stays_as_it_is_when_the_log_cannot_be_written() {
    let preview = with_sign_in();
    // A file in the place of the folder stops every write, whoever runs the test.
    fs::create_dir_all(preview.log_folder().parent().unwrap()).unwrap();
    fs::write(preview.log_folder(), "").unwrap();
    preview
        .put_standing(
            "bob",
            &json!({"state":"blocked","storageBytes":0}),
            StatusCode::INTERNAL_SERVER_ERROR,
        )
        .await;
    let bob = preview.get("/api/me", &preview.bob, StatusCode::OK).await;
    assert_eq!(bob["state"], "active");
}
