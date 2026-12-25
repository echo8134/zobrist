use std::fmt::Write as _;
use std::fs;
use std::ops::Range;
use std::path::{Path, PathBuf};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use axum::body::Body;
use axum::http::{Method, Request, StatusCode, header};
use ed25519_dalek::{Signature, Signer as _, SigningKey, VerifyingKey};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::task::spawn_blocking;

use super::storage::ONE;
use super::workos::Browser;
use super::{Preview, arguments, router};

const DAY: u64 = 24 * 60 * 60;

fn now() -> u64 {
    let time = SystemTime::now().duration_since(UNIX_EPOCH).unwrap();
    time.as_secs()
}

fn folder_name(account: &str) -> String {
    hex::encode(Sha256::digest(account))
}

fn training(number: u64, time: u64, account: &str, round: u64) -> Value {
    json!({"number":number,"time":time,"account":folder_name(account),
        "kind":"training","round":round})
}

fn message(number: u64, time: u64, id: &str) -> Value {
    let nobody = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
    json!({"number":number,"time":time,"account":nobody,"kind":"message","message":id})
}

fn on_training(method: &str, code: &str, body: &Value) -> Request<Body> {
    Request::builder()
        .method(method)
        .uri("/api/sync/training")
        .header(header::AUTHORIZATION, format!("Bearer {code}"))
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body.to_string()))
        .unwrap()
}

/// A list of a server with another key.
fn signed(next: u64, time: u64, entries: &[Value]) -> String {
    let key = SigningKey::from_bytes(&[7; 32]);
    let first = entries
        .first()
        .map_or(json!(next), |entry| entry["number"].clone());
    let key_text = hex::encode(key.verifying_key().to_bytes());
    let header = json!({"format":1,"key":key_text,"first":first,"next":next,"time":time});
    let mut text = format!("{header}\n");
    for entry in entries {
        writeln!(text, "{entry}").unwrap();
    }
    let signature = hex::encode(key.sign(text.as_bytes()).to_bytes());
    text + &json!({"signature":signature}).to_string() + "\n"
}

/// The first line and the entries, after a check of the signature.
fn read(path: &Path) -> (Value, Vec<Value>) {
    let text = fs::read_to_string(path).unwrap();
    let mut lines: Vec<Value> = text
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    let seal = lines.pop().unwrap();
    let header = lines.remove(0);
    let mut key = [0; 32];
    hex::decode_to_slice(header["key"].as_str().unwrap(), &mut key).unwrap();
    let mut signature = [0; 64];
    hex::decode_to_slice(seal["signature"].as_str().unwrap(), &mut signature).unwrap();
    let signed = &text[..text.rfind("{\"signature\"").unwrap()];
    VerifyingKey::from_bytes(&key)
        .unwrap()
        .verify_strict(signed.as_bytes(), &Signature::from(signature))
        .unwrap();
    (header, lines)
}

fn copy(from: &Path, to: &Path) {
    fs::create_dir_all(to).unwrap();
    for entry in fs::read_dir(from).unwrap() {
        let entry = entry.unwrap();
        let target = to.join(entry.file_name());
        if entry.file_type().unwrap().is_dir() {
            copy(&entry.path(), &target);
        } else {
            fs::copy(entry.path(), target).unwrap();
        }
    }
}

impl Preview {
    fn list(&self) -> PathBuf {
        self.accounts().join("deletions.jsonl")
    }

    /// Saves one training result and returns the marker of the device.
    async fn train(&self, code: &str, marker: &Value) -> Value {
        let body = json!({"marker":marker,"entries":[{"id":"result-000000001","body":{}}]});
        let answer = self
            .api(on_training("POST", code, &body), StatusCode::OK)
            .await;
        if answer["restart"].is_null() {
            answer["marker"].clone()
        } else {
            Box::pin(self.train(code, &answer["marker"])).await
        }
    }

    async fn saved(&self, code: &str) -> u64 {
        let state = self.get("/api/sync", code, StatusCode::OK).await;
        state["training"]["bytes"].as_u64().unwrap()
    }

    async fn delete_training(&self, code: &str, status: StatusCode) -> Value {
        self.api(on_training("DELETE", code, &Value::Null), status)
            .await
    }

    async fn delete_account(&self, id: &str) {
        let blocked = json!({"state":"blocked","storageBytes":8192});
        self.decide(id, &blocked, StatusCode::OK).await;
        let request = Request::delete(format!("/api/admin/accounts/{id}"))
            .header(header::AUTHORIZATION, format!("Bearer {}", self.alice))
            .body(Body::empty())
            .unwrap();
        self.api(request, StatusCode::OK).await;
    }

    /// Everybody in these tests signs up with the address same@example.test.
    async fn with_a_player() -> (Self, Browser) {
        let preview = Self::administered(&json!({
            "workos":{"clientId":"client_preview"},
            "storage":{"totalBytes":24576,"accountBytes":8192}
        }));
        let browser = preview.login("One").await;
        let active = json!({"state":"active","storageBytes":8192});
        preview.decide(ONE, &active, StatusCode::OK).await;
        preview.api(browser.save("English"), StatusCode::OK).await;
        (preview, browser)
    }

    /// Gives a message without a name its case, as on the day after it was sent. Returns its ID.
    async fn next_day(&mut self) -> String {
        let id = self.yesterday().remove(0);
        self.configure(&json!({}));
        for _ in 0..100 {
            if self.cases().await["cases"][0]["messages"][0]["id"] == id {
                break;
            }
            thread::sleep(Duration::from_millis(50));
        }
        assert_eq!(self.cases().await["cases"][0]["messages"][0]["id"], id);
        id
    }

    async fn delete_message(&self, id: &str, status: StatusCode) -> Value {
        let path = format!("/api/admin/cases/1/messages/{id}");
        let request = Self::with_body("DELETE", &path, &self.alice, &Value::Null);
        self.api(request, status).await
    }

    /// What a backup holds, put back beside the running server.
    fn restored_copy(&self) -> PathBuf {
        let config = self.directory.path().join("copy.json");
        let folder = self.directory.path().join("copy.json.analyses");
        if folder.exists() {
            fs::remove_dir_all(&folder).unwrap();
        }
        fs::copy(self.directory.path().join("config.json"), &config).unwrap();
        copy(&self.accounts(), &folder);
        fs::remove_file(folder.join("deletions.key")).unwrap();
        fs::write(folder.join("restored"), "").unwrap();
        config
    }
}

async fn repeat(config: &Path, list: &Path, options: &[&str]) -> Result<Value, String> {
    let mut all = vec!["--repeat-deletions", list.to_str().unwrap()];
    all.extend(options);
    let arguments = arguments(config, &all);
    spawn_blocking(move || {
        crate::restored::repeat(&arguments, arguments.repeat_deletions.as_ref().unwrap())
            .map(|repeated| serde_json::to_value(repeated).unwrap())
            .map_err(|error| error.to_string())
    })
    .await
    .unwrap()
}

#[tokio::test]
async fn each_deletion_is_one_entry_in_a_signed_list() {
    let start = now();
    let (preview, _browser) = Preview::with_a_player().await;
    let (header, entries) = read(&preview.list());
    assert_eq!(
        (&header["format"], &header["first"], &header["next"]),
        (&json!(1), &json!(1), &json!(1))
    );
    assert!((start..=now()).contains(&header["time"].as_u64().unwrap()));
    assert_eq!(entries, Vec::<Value>::new());

    preview.train(&preview.bob, &Value::Null).await;
    let deleted = preview.delete_training(&preview.bob, StatusCode::OK).await;
    preview.delete_account(ONE).await;
    let (header, entries) = read(&preview.list());
    assert_eq!((&header["first"], &header["next"]), (&json!(1), &json!(3)));
    let marker = deleted["marker"].as_str().unwrap();
    let round: u64 = marker.split_once('.').unwrap().1.parse().unwrap();
    assert_eq!(
        entries,
        [
            training(1, entries[0]["time"].as_u64().unwrap(), "bob", round),
            json!({"number":2,"time":header["time"],"account":folder_name(ONE),"kind":"account"}),
        ]
    );
}

#[tokio::test]
async fn the_key_stays_and_the_list_goes_on_after_a_restart() {
    let mut preview = Preview::new();
    preview.train(&preview.bob, &Value::Null).await;
    preview.delete_training(&preview.bob, StatusCode::OK).await;
    let (before, entries) = read(&preview.list());
    preview.configure(&json!({}));
    let (after, same) = read(&preview.list());
    assert_eq!(after["key"], before["key"]);
    assert_eq!(after["next"], 2);
    assert_eq!(same, entries);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        let key = fs::metadata(preview.accounts().join("deletions.key")).unwrap();
        assert_eq!(key.permissions().mode() & 0o777, 0o600);
    }
}

#[tokio::test]
async fn deleting_training_results_that_are_gone_adds_no_entry() {
    let preview = Preview::new();
    let first = preview.delete_training(&preview.bob, StatusCode::OK).await;
    preview.train(&preview.bob, &Value::Null).await;
    let second = preview.delete_training(&preview.bob, StatusCode::OK).await;
    let third = preview.delete_training(&preview.bob, StatusCode::OK).await;
    assert!(first != second && second != third);
    assert_eq!(read(&preview.list()).0["next"], 2);
}

#[tokio::test]
async fn an_entry_goes_after_35_days() {
    let mut preview = Preview::new();
    let old = now() - 35 * DAY;
    let list = signed(
        8,
        old,
        &[
            training(5, old - 60, "bob", 1),
            training(6, old + 60, "bob", 2),
            // The clock was set back in between, and the numbers must stay without a gap.
            training(7, old - 60, "bob", 3),
        ],
    );
    fs::write(preview.list(), list).unwrap();
    preview.configure(&json!({}));
    let (header, entries) = read(&preview.list());
    assert_eq!((&header["first"], &header["next"]), (&json!(6), &json!(8)));
    assert_eq!(entries.len(), 2);
}

#[tokio::test]
async fn the_time_of_the_list_never_goes_back() {
    let mut preview = Preview::new();
    let ahead = now() + DAY;
    fs::write(preview.list(), signed(1, ahead, &[])).unwrap();
    preview.configure(&json!({}));
    assert_eq!(read(&preview.list()).0["time"], ahead);
}

#[tokio::test]
async fn one_account_has_at_most_1000_entries_and_can_still_go_as_a_whole() {
    let (mut preview, _browser) = Preview::with_a_player().await;
    preview.train(&preview.bob, &Value::Null).await;
    let time = now();
    let mut entries: Vec<_> = (1..=999)
        .map(|number| training(number, time, "bob", number))
        .collect();
    entries.extend((1000..=1999).map(|number| training(number, time, ONE, number)));
    fs::write(preview.list(), signed(2000, time, &entries)).unwrap();
    preview.configure(&json!({}));
    preview.delete_training(&preview.bob, StatusCode::OK).await;
    preview.train(&preview.bob, &Value::Null).await;
    let bytes = preview.saved(&preview.bob).await;
    assert_eq!(
        preview
            .delete_training(&preview.bob, StatusCode::TOO_MANY_REQUESTS)
            .await,
        json!({"error":"This account deleted too often in the last weeks. Try again later."})
    );
    assert_eq!(preview.saved(&preview.bob).await, bytes);
    assert_eq!(read(&preview.list()).0["next"], 2001);

    preview.delete_account(ONE).await;
    assert_eq!(read(&preview.list()).0["next"], 2002);
}

#[tokio::test]
async fn an_administrator_can_delete_more_than_1000_messages() {
    let mut preview = Preview::new();
    preview.bob_sends_unnamed("Hello", StatusCode::OK).await;
    let time = now();
    let entries: Vec<_> = (1..=1000)
        .map(|number| message(number, time, "0123456789abcdef"))
        .collect();
    fs::write(preview.list(), signed(1001, time, &entries)).unwrap();
    let id = preview.next_day().await;
    preview.delete_message(&id, StatusCode::OK).await;
    let (_, entries) = read(&preview.list());
    let last = entries.last().unwrap();
    assert_eq!(last, &message(1001, last["time"].as_u64().unwrap(), &id));
}

#[tokio::test]
async fn a_full_list_drops_its_oldest_entry() {
    let mut preview = Preview::new();
    let time = now();
    let entries: Vec<_> = (1..=20_000)
        .map(|number| training(number, time, &number.to_string(), 1))
        .collect();
    fs::write(preview.list(), signed(20_001, time, &entries)).unwrap();
    preview.configure(&json!({}));
    preview.train(&preview.bob, &Value::Null).await;
    preview.delete_training(&preview.bob, StatusCode::OK).await;
    let (header, entries) = read(&preview.list());
    assert_eq!(
        (&header["first"], &header["next"]),
        (&json!(2), &json!(20_002))
    );
    assert_eq!(entries.len(), 20_000);
}

#[tokio::test]
async fn nothing_is_deleted_without_its_entry() {
    let (preview, _browser) = Preview::with_a_player().await;
    preview.train(&preview.bob, &Value::Null).await;
    let bytes = preview.saved(&preview.bob).await;
    let blocked = json!({"state":"blocked","storageBytes":8192});
    preview.decide(ONE, &blocked, StatusCode::OK).await;
    // No file can take the place of a folder.
    fs::remove_file(preview.list()).unwrap();
    fs::create_dir(preview.list()).unwrap();
    preview
        .delete_training(&preview.bob, StatusCode::INTERNAL_SERVER_ERROR)
        .await;
    assert_eq!(preview.saved(&preview.bob).await, bytes);
    let request = Request::delete(format!("/api/admin/accounts/{ONE}"))
        .header(header::AUTHORIZATION, format!("Bearer {}", preview.alice))
        .body(Body::empty())
        .unwrap();
    preview
        .api(request, StatusCode::INTERNAL_SERVER_ERROR)
        .await;
    assert!(preview.accounts().join(folder_name(ONE)).exists());
}

#[tokio::test]
async fn a_message_without_a_name_stays_without_its_entry() {
    let mut preview = Preview::new();
    preview.bob_sends_unnamed("Hello", StatusCode::OK).await;
    let id = preview.next_day().await;
    let before = preview.cases().await;
    // No file can take the place of a folder.
    fs::remove_file(preview.list()).unwrap();
    fs::create_dir(preview.list()).unwrap();
    preview
        .delete_message(&id, StatusCode::INTERNAL_SERVER_ERROR)
        .await;
    assert_eq!(preview.cases().await, before);
}

#[tokio::test]
async fn a_damaged_list_or_key_stops_the_start() {
    let preview = Preview::new();
    let config = preview.directory.path().join("config.json");
    let intact = fs::read_to_string(preview.list()).unwrap();
    let time = now();
    let gap = [training(1, time, "bob", 1), training(3, time, "bob", 2)];
    for damaged in [
        "",
        "\n",
        &intact.replace("\"next\":1", "\"next\":2"),
        intact.trim_end(),
        &signed(4, time, &gap),
        &signed(3, time, &gap[..1]),
    ] {
        fs::write(preview.list(), damaged).unwrap();
        assert!(router(&config, None).is_err(), "{damaged}");
    }
    fs::write(preview.list(), intact).unwrap();
    assert!(router(&config, None).is_ok());
    fs::write(preview.accounts().join("deletions.key"), "12").unwrap();
    assert!(router(&config, None).is_err());
}

#[tokio::test]
async fn a_restored_copy_forgets_what_was_deleted_after_it() {
    let (mut preview, _browser) = Preview::with_a_player().await;
    preview.train(&preview.bob, &Value::Null).await;
    preview.delete_training(&preview.bob, StatusCode::OK).await;
    let device = preview.train(&preview.bob, &Value::Null).await;
    let config = preview.restored_copy();
    let folder = config.with_added_extension("analyses");
    let error = router(&config, None).err().unwrap().to_string();
    assert_eq!(
        error,
        "These accounts come from a backup and can have what was deleted since. \
         Run --repeat-deletions with the newest list of deletions first."
    );

    preview.delete_account(ONE).await;
    preview.delete_training(&preview.bob, StatusCode::OK).await;
    // The account is still active in the copy.
    let account = fs::read_to_string(folder.join(folder_name(ONE)).join("account.json")).unwrap();
    assert!(account.contains("\"active\""));
    assert_eq!(
        repeat(&config, &preview.list(), &[]).await,
        Ok(json!({"accounts":1,"messages":0,"training":1}))
    );
    assert!(!folder.join(folder_name(ONE)).exists());
    assert!(!folder.join("restored").exists());
    let list = folder.join("deletions.jsonl");
    assert_eq!(fs::read(&list).unwrap(), fs::read(preview.list()).unwrap());

    preview.app = router(&config, None).unwrap();
    let (newest, entries) = read(&preview.list());
    let (header, repeated) = read(&list);
    assert_eq!((&header["next"], &repeated), (&newest["next"], &entries));
    assert_ne!(header["key"], newest["key"]);
    assert_eq!(preview.saved(&preview.bob).await, 0);
    let body = json!({"marker":device,"entries":[]});
    let answer = preview
        .api(on_training("POST", &preview.bob, &body), StatusCode::OK)
        .await;
    assert_eq!(answer["restart"], "forget");
    let log = preview
        .get("/api/admin/log", &preview.alice, StatusCode::OK)
        .await;
    let entry = &log["entries"][0];
    assert_eq!(
        entry,
        &json!({"time":entry["time"],"by":"The server","kind":"deletionsRepeated",
            "accounts":1,"messages":0,"training":1})
    );
    let stored: String = fs::read_dir(folder.join("log"))
        .unwrap()
        .map(|day| fs::read_to_string(day.unwrap().path()).unwrap())
        .collect();
    assert!(!stored.contains("same@example.test"));
}

#[tokio::test]
async fn the_notes_of_a_copy_forget_a_deleted_player_too() {
    let (preview, browser) = Preview::with_a_player().await;
    let hello = json!({"text":"Hello","app":"web"});
    for _ in 0..2 {
        let feedback = browser.change(Method::POST, "/api/feedback", &hello);
        preview.api(feedback, StatusCode::OK).await;
    }
    let feedback = Preview::with_body("POST", "/api/feedback", &preview.bob, &hello);
    preview.api(feedback, StatusCode::OK).await;
    let cases = preview.cases().await;
    let of_bob = cases["cases"][0]["messages"][0]["id"].as_str().unwrap();
    let notes = json!({"state":"new","notes":"One lives in Bonn."});
    for (path, body) in [
        ("1", &notes),
        ("2", &notes),
        (&format!("2/messages/{of_bob}"), &Value::Null),
    ] {
        let path = format!("/api/admin/cases/{path}");
        let request = Preview::with_body("PUT", &path, &preview.alice, body);
        preview.api(request, StatusCode::OK).await;
    }
    let config = preview.restored_copy();
    preview.delete_account(ONE).await;
    repeat(&config, &preview.list(), &[]).await.unwrap();
    let cases = config.with_added_extension("analyses").join("cases");
    let stored = ["1.json", "2.json"].map(|case| fs::read_to_string(cases.join(case)).unwrap());
    assert_eq!(
        stored,
        [
            r#"{"state":"done","notes":""}"#,
            r#"{"state":"new","notes":"One lives in Bonn.\n\nA player of this case deleted their account. Remove what the notes say about them."}"#
        ]
    );
}

#[tokio::test]
async fn a_restored_copy_forgets_the_messages_without_a_name_that_were_deleted_after_it() {
    for (from_the_same_day, notes) in [
        (true, None),
        (false, Some(r#"{"state":"done","notes":""}"#)),
    ] {
        let mut preview = Preview::new();
        preview.bob_sends_unnamed("Hello", StatusCode::OK).await;
        let mut config = preview.restored_copy();
        let id = preview.next_day().await;
        let case = json!({"state":"new","notes":"Is this Bob?"});
        let case = Preview::with_body("PUT", "/api/admin/cases/1", &preview.alice, &case);
        preview.api(case, StatusCode::OK).await;
        if !from_the_same_day {
            config = preview.restored_copy();
        }
        preview.delete_message(&id, StatusCode::OK).await;
        assert_eq!(
            repeat(&config, &preview.list(), &[]).await,
            Ok(json!({"accounts":0,"messages":1,"training":0}))
        );
        let folder = config.with_added_extension("analyses");
        let messages = fs::read_dir(folder.join("anonymous")).unwrap();
        assert_eq!(messages.count(), 0);
        let case = fs::read_to_string(folder.join("cases/1.json"));
        assert_eq!(case.ok().as_deref(), notes);
    }
}

#[tokio::test]
async fn the_log_shows_a_repetition_from_before_messages_were_counted() {
    let mut preview = Preview::administered(&json!({}));
    let config = preview.restored_copy();
    repeat(&config, &preview.list(), &[]).await.unwrap();
    let folder = config.with_added_extension("analyses");
    let day = fs::read_dir(folder.join("log")).unwrap().next().unwrap();
    let day = day.unwrap().path();
    let entries = fs::read_to_string(&day).unwrap();
    assert!(entries.contains(r#","messages":0"#));
    fs::write(&day, entries.replace(r#","messages":0"#, "")).unwrap();
    preview.app = router(&config, None).unwrap();
    let log = preview
        .get("/api/admin/log", &preview.alice, StatusCode::OK)
        .await;
    let entry = &log["entries"][0];
    assert_eq!(
        entry,
        &json!({"time":entry["time"],"by":"The server","kind":"deletionsRepeated",
            "accounts":0,"messages":0,"training":0})
    );
}

#[tokio::test]
async fn a_repetition_that_stopped_can_run_again() {
    let (preview, _browser) = Preview::with_a_player().await;
    let config = preview.restored_copy();
    let folder = config.with_added_extension("analyses");
    preview.delete_account(ONE).await;
    let account = folder.join(folder_name(ONE));
    let record = fs::read(account.join("account.json")).unwrap();
    let old_list = fs::read(folder.join("deletions.jsonl")).unwrap();
    for (left, list) in [(true, &old_list), (false, &old_list)] {
        fs::create_dir_all(&account).unwrap();
        if left {
            fs::write(account.join("account.json"), &record).unwrap();
        }
        fs::write(folder.join("deletions.jsonl"), list).unwrap();
        fs::write(folder.join("restored"), "").unwrap();
        assert_eq!(
            repeat(&config, &preview.list(), &[]).await,
            Ok(json!({"accounts":1,"messages":0,"training":0}))
        );
        assert!(!account.exists());
    }
    // It stopped after the list was in place.
    fs::write(folder.join("restored"), "").unwrap();
    assert_eq!(
        repeat(&config, &preview.list(), &[]).await,
        Ok(json!({"accounts":0,"messages":0,"training":0}))
    );
    assert!(router(&config, None).is_ok());
}

#[tokio::test]
async fn a_repetition_that_fails_leaves_the_list_of_the_copy() {
    let (preview, _browser) = Preview::with_a_player().await;
    let config = preview.restored_copy();
    let folder = config.with_added_extension("analyses");
    let list = fs::read(folder.join("deletions.jsonl")).unwrap();
    preview.delete_account(ONE).await;
    fs::write(folder.join("engine.json"), "{").unwrap();
    assert_eq!(
        repeat(&config, &preview.list(), &[]).await,
        Err("Cannot change the hours of the engine.".into())
    );
    assert_eq!(fs::read(folder.join("deletions.jsonl")).unwrap(), list);
    assert!(folder.join("restored").exists());
    fs::remove_file(folder.join("engine.json")).unwrap();
    assert_eq!(
        repeat(&config, &preview.list(), &[]).await,
        Ok(json!({"accounts":1,"messages":0,"training":0}))
    );
}

#[tokio::test]
async fn a_copy_that_is_too_old_needs_the_exact_numbers_that_are_missing() {
    let preview = Preview::new();
    let device = preview.train(&preview.bob, &Value::Null).await;
    let config = preview.restored_copy();
    let folder = config.with_added_extension("analyses");
    let newest = preview.directory.path().join("newest.jsonl");
    let time = now();
    fs::write(&newest, signed(5, time, &[training(4, time, "bob", 9)])).unwrap();
    let before = fs::read(folder.join("deletions.jsonl")).unwrap();
    for options in [&[][..], &["--without", "1-2"], &["--without", "1-4"]] {
        assert_eq!(
            repeat(&config, &newest, options).await,
            Err(
                "The copy does not know the deletions 1-3, and the list does not have them any \
                 more. Add --without 1-3 to go on without them."
                    .into()
            )
        );
    }
    assert_eq!(fs::read(folder.join("deletions.jsonl")).unwrap(), before);
    assert!(folder.join("restored").exists());
    assert_eq!(
        repeat(&config, &newest, &["--without", "1-3"]).await,
        Ok(json!({"accounts":0,"messages":0,"training":1}))
    );

    // The results never reached the copy, but the device must not send them again.
    let mut preview = preview;
    preview.app = router(&config, None).unwrap();
    let body = json!({"marker":device,"entries":[]});
    let answer = preview
        .api(on_training("POST", &preview.bob, &body), StatusCode::OK)
        .await;
    assert_eq!(answer["restart"], "forget");
}

#[tokio::test]
async fn a_round_counts_in_a_copy_without_the_results() {
    let mut preview = Preview::new();
    let config = preview.restored_copy();
    let device = preview.train(&preview.bob, &Value::Null).await;
    preview.delete_training(&preview.bob, StatusCode::OK).await;
    repeat(&config, &preview.list(), &[]).await.unwrap();
    preview.app = router(&config, None).unwrap();
    let body = json!({"marker":device,"entries":[]});
    let answer = preview
        .api(on_training("POST", &preview.bob, &body), StatusCode::OK)
        .await;
    assert_eq!(answer["restart"], "forget");
}

#[tokio::test]
async fn a_later_round_in_the_copy_keeps_its_results() {
    let mut preview = Preview::new();
    preview.delete_training(&preview.bob, StatusCode::OK).await;
    preview.train(&preview.bob, &Value::Null).await;
    let bytes = preview.saved(&preview.bob).await;
    let config = preview.restored_copy();
    let newest = preview.directory.path().join("newest.jsonl");
    let time = now();
    fs::write(&newest, signed(2, time, &[training(1, time, "bob", 9)])).unwrap();
    repeat(&config, &newest, &[]).await.unwrap();
    preview.app = router(&config, None).unwrap();
    assert_eq!(preview.saved(&preview.bob).await, bytes);
}

#[tokio::test]
async fn a_repetition_refuses_live_accounts_and_the_wrong_list() {
    let preview = Preview::new();
    preview.train(&preview.bob, &Value::Null).await;
    let older = preview.directory.path().join("older.jsonl");
    fs::copy(preview.list(), &older).unwrap();
    preview.delete_training(&preview.bob, StatusCode::OK).await;
    let live = preview.directory.path().join("config.json");
    assert_eq!(
        repeat(&live, &preview.list(), &[]).await,
        Err("Only accounts from a backup can have deletions to repeat. \
             They lie beside an empty file with the name restored."
            .into())
    );
    let config = preview.restored_copy();
    assert_eq!(
        repeat(&config, &older, &[]).await,
        Err("The copy knows more deletions than this list. Take the newest one.".into())
    );
    fs::write(&older, "{}").unwrap();
    assert!(repeat(&config, &older, &[]).await.is_err());
    let missing = preview.directory.path().join("missing.jsonl");
    assert!(repeat(&config, &missing, &[]).await.is_err());
    assert!(router(&config, None).is_err());
}

#[tokio::test]
async fn kinds_of_a_newer_version_are_kept_but_not_repeated() {
    let mut preview = Preview::new();
    preview.train(&preview.bob, &Value::Null).await;
    let time = now();
    let newer = json!({"number":2,"time":time,"account":folder_name("bob"),
        "kind":"file","file":"0f","parts":[1,{"b":null,"a":18_446_744_073_709_551_615_u64}]});
    let entries = [training(1, time, "bob", 9), newer];
    fs::write(preview.list(), signed(3, time, &entries)).unwrap();
    preview.configure(&json!({}));
    preview.delete_training(&preview.bob, StatusCode::OK).await;
    let (header, kept) = read(&preview.list());
    assert_eq!((&header["first"], &header["next"]), (&json!(1), &json!(4)));
    assert_eq!(kept[..2], entries);

    // A copy that already knows the entry has nothing to repeat.
    let config = preview.restored_copy();
    assert_eq!(
        repeat(&config, &preview.list(), &[]).await,
        Ok(json!({"accounts":0,"messages":0,"training":0}))
    );

    let preview = Preview::new();
    preview.train(&preview.bob, &Value::Null).await;
    let config = preview.restored_copy();
    let newest = preview.directory.path().join("newest.jsonl");
    fs::write(&newest, signed(3, time, &entries)).unwrap();
    let folder = config.with_added_extension("analyses");
    let saved = folder.join(folder_name("bob")).join("training.jsonl");
    let before = fs::read(&saved).unwrap();
    assert_eq!(
        repeat(&config, &newest, &[]).await,
        Err("Only a newer version of the server can repeat all of these deletions.".into())
    );
    assert_eq!(fs::read(&saved).unwrap(), before);
    assert!(folder.join("restored").exists());
}

#[tokio::test]
async fn a_folder_without_a_record_goes_too() {
    let preview = Preview::new();
    let config = preview.restored_copy();
    let account = config
        .with_added_extension("analyses")
        .join(folder_name("old"));
    fs::create_dir_all(account.join("0".repeat(32))).unwrap();
    let newest = preview.directory.path().join("newest.jsonl");
    let time = now();
    let gone = |number: u64, id: &str| json!({"number":number,"time":time,"account":folder_name(id),"kind":"account"});
    fs::write(
        &newest,
        signed(3, time, &[gone(1, "old"), gone(2, "unknown")]),
    )
    .unwrap();
    assert_eq!(
        repeat(&config, &newest, &[]).await,
        Ok(json!({"accounts":2,"messages":0,"training":0}))
    );
    assert!(!account.exists());
}

#[test]
fn only_a_repetition_goes_without_a_port_and_only_it_takes_missing_numbers() {
    use clap::Parser as _;
    let parse = |options: &[&str]| {
        crate::Arguments::try_parse_from(
            ["zobrist-server", "--config", "a.json"]
                .into_iter()
                .chain(options.iter().copied()),
        )
    };
    assert!(parse(&[]).is_err());
    assert!(parse(&["--port", "1", "--without", "1-2"]).is_err());
    let repetition = ["--repeat-deletions", "b.jsonl", "--without"];
    let numbers =
        |text| -> Option<Range<u64>> { parse(&[&repetition[..], &[text]].concat()).ok()?.without };
    assert_eq!(numbers("5-9"), Some(5..10));
    assert_eq!(numbers("5-5"), Some(5..6));
    for invalid in ["", "5", "9-5", "a-9", "5-18446744073709551615"] {
        assert_eq!(numbers(invalid), None, "{invalid}");
    }
}
