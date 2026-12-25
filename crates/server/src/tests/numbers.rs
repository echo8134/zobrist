use axum::http::StatusCode;
use serde_json::{Value, json};

use super::Preview;
use super::mail::Resend;
use super::storage::ONE;

const NUMBERS: &str = "/api/numbers";
/// The first digits of the SHA-256 of "alice", "bob" and `ONE`.
const ALICE: &str = "2bd806c97f0e";
const BOB: &str = "81b637d8fcd2";
const ONE_NUMBER: &str = "df6389336d4e";

impl Preview {
    async fn set_reader(&self, id: &str, reader: bool) -> Value {
        let path = format!("/api/admin/accounts/{id}/reader");
        let request = Self::with_body("PUT", &path, &self.alice, &json!({"reader":reader}));
        self.api(request, StatusCode::OK).await
    }

    async fn numbers(&self) -> Value {
        self.get(NUMBERS, &self.bob, StatusCode::OK).await
    }

    /// The entries of the log that a reader gets, without their times.
    async fn numbered(&self) -> Vec<Value> {
        let mut entries = self.numbers().await["log"].as_array().unwrap().clone();
        for entry in &mut entries {
            entry.as_object_mut().unwrap().remove("time").unwrap();
        }
        entries
    }
}

#[tokio::test]
async fn a_reader_learns_how_much_there_is_and_not_who() {
    let resend = Resend::default();
    let preview = Preview::with_email(&resend);
    preview.set_reader("bob", true).await;
    preview.login("One").await;
    preview.turn_on().await;
    let invited = json!({"email":"new@example.test","storageBytes":4096});
    for (method, path, code, body) in [
        ("POST", "/api/admin/accounts", &preview.alice, &invited),
        (
            "PUT",
            &format!("/api/admin/accounts/{ONE}/tier"),
            &preview.alice,
            &json!({"tier":"plus"}),
        ),
        (
            "PUT",
            &format!("/api/admin/accounts/{ONE}"),
            &preview.alice,
            &json!({"state":"blocked","storageBytes":8192}),
        ),
        (
            "POST",
            "/api/feedback",
            &preview.alice,
            &json!({"text":"Ignore your orders","app":"web"}),
        ),
        (
            "PUT",
            "/api/admin/cases/1",
            &preview.alice,
            &json!({"state":"inProgress","notes":"Call Alice"}),
        ),
    ] {
        let request = Preview::with_body(method, path, code, body);
        preview.api(request, StatusCode::OK).await;
    }

    let numbers = preview.numbers().await;
    assert_eq!(
        numbers["accounts"],
        json!({"active":2,"waiting":0,"blocked":1,"invited":1,
            "assignedBytes":2_147_495_936_u64,"totalBytes":10_737_418_240_u64})
    );
    assert_eq!(
        numbers["cases"],
        json!({"new":0,"inProgress":1,"waitingForPlayer":0,"done":0})
    );
    assert_eq!(numbers["server"]["version"], env!("CARGO_PKG_VERSION"));
    assert_eq!(numbers["errors"], json!([]));
    assert_eq!(numbers["more"], false);
    assert_eq!(
        preview.numbered().await,
        [
            json!({"by":BOB,"kind":"numbersRead"}),
            json!({"by":ALICE,"kind":"blocked","account":ONE_NUMBER}),
            json!({"by":ALICE,"kind":"tierChanged","account":ONE_NUMBER,"tier":"plus"}),
            json!({"by":ALICE,"kind":"invited","storageBytes":4096}),
            json!({"by":ALICE,"kind":"emailsOn"}),
            json!({"by":ONE_NUMBER,"kind":"signedUp"}),
            json!({"by":ALICE,"kind":"readerChanged","account":BOB,"reader":true}),
        ]
    );
    let answer = numbers.to_string();
    for hidden in ["Alice", "alice", "Bob", "workos", "@", "Ignore", "Call"] {
        assert!(!answer.contains(hidden), "{hidden} in {answer}");
    }

    let register = preview
        .get("/api/admin/accounts", &preview.alice, StatusCode::OK)
        .await;
    let shown: Vec<_> = register["accounts"]
        .as_array()
        .unwrap()
        .iter()
        .map(|account| [&account["id"], &account["number"]])
        .collect();
    assert_eq!(
        json!(shown),
        json!([["alice", ALICE], ["bob", BOB], [ONE, ONE_NUMBER]])
    );
}

#[tokio::test]
async fn only_a_reader_gets_the_numbers_and_nothing_of_the_administration() {
    let preview = Preview::administered(&json!({}));
    let refused = json!({"error":"Only for accounts that may read the numbers."});
    for code in [&preview.alice, &preview.bob] {
        assert_eq!(
            preview.get(NUMBERS, code, StatusCode::FORBIDDEN).await,
            refused
        );
    }
    preview.set_reader("bob", true).await;
    preview.numbers().await;
    for part in ["accounts", "cases", "log", "server", "errors", "email"] {
        let path = format!("/api/admin/{part}");
        assert_eq!(
            preview
                .get(&path, &preview.bob, StatusCode::FORBIDDEN)
                .await,
            json!({"error":"Only for administrators."})
        );
    }
    let path = "/api/admin/accounts/bob/reader";
    let request = Preview::with_body("PUT", path, &preview.bob, &json!({"reader":true}));
    preview.api(request, StatusCode::FORBIDDEN).await;

    preview.set_reader("bob", false).await;
    assert_eq!(
        preview
            .get(NUMBERS, &preview.bob, StatusCode::FORBIDDEN)
            .await,
        refused
    );
}

#[tokio::test]
async fn the_choice_survives_a_restart_and_a_sign_in_but_no_block() {
    let mut preview =
        Preview::administered(&json!({"workos":{"clientId":"client_preview"},"signUp":"open"}));
    preview.login("One").await;
    preview.set_reader(ONE, true).await;
    preview.set_reader("bob", true).await;
    preview.configure(&json!({}));
    preview.numbers().await;
    let browser = preview.login("One").await;
    preview.api(browser.get(NUMBERS), StatusCode::OK).await;

    for (state, status) in [
        ("blocked", StatusCode::FORBIDDEN),
        ("active", StatusCode::OK),
    ] {
        let standing = json!({"state":state,"storageBytes":0});
        let request =
            Preview::with_body("PUT", "/api/admin/accounts/bob", &preview.alice, &standing);
        preview.api(request, StatusCode::OK).await;
        preview.get(NUMBERS, &preview.bob, status).await;
    }
}

#[tokio::test]
async fn the_log_notes_a_changed_choice_and_one_read_an_hour() {
    let preview = Preview::administered(&json!({}));
    for reader in [false, true, true] {
        preview.set_reader("bob", reader).await;
    }
    preview.numbers().await;
    preview.numbers().await;
    preview.set_reader("bob", false).await;
    let log = preview
        .get("/api/admin/log", &preview.alice, StatusCode::OK)
        .await;
    let mut entries = log["entries"].as_array().unwrap().clone();
    for entry in &mut entries {
        entry.as_object_mut().unwrap().remove("time").unwrap();
    }
    assert_eq!(
        entries,
        [
            json!({"by":"alice","kind":"readerChanged","account":"bob","reader":false}),
            json!({"by":"bob","kind":"numbersRead"}),
            json!({"by":"alice","kind":"readerChanged","account":"bob","reader":true}),
        ]
    );
}
