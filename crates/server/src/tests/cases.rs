use std::fs;
use std::path::PathBuf;

use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use super::Preview;
use crate::workos::now;

const CASES: &str = "/api/admin/cases";
/// An ID from a time long ago, so its message is older than those that a test sends.
const OLD: &str = "1700000000-0123abcd";

impl Preview {
    pub(super) fn data(&self) -> PathBuf {
        self.directory.path().join("config.json.analyses")
    }

    async fn send_feedback(&self, code: &str, text: &str) {
        let body = json!({"text":text,"app":"web"});
        let request = Self::with_body("POST", "/api/feedback", code, &body);
        self.api(request, StatusCode::OK).await;
    }

    pub(super) fn with_body(method: &str, path: &str, code: &str, body: &Value) -> Request<Body> {
        Request::builder()
            .method(method)
            .uri(path)
            .header(header::AUTHORIZATION, format!("Bearer {code}"))
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body.to_string()))
            .unwrap()
    }

    pub(super) async fn cases(&self) -> Value {
        self.get(CASES, &self.alice, StatusCode::OK).await
    }

    async fn on_cases(&self, method: &str, path: &str, body: &Value, status: StatusCode) -> Value {
        let request = Self::with_body(method, &format!("{CASES}{path}"), &self.alice, body);
        self.api(request, status).await
    }

    /// The number, status, notes and texts of each case.
    async fn outline(&self) -> Vec<Value> {
        let all = self.cases().await;
        let cases = all["cases"].as_array().unwrap();
        cases
            .iter()
            .map(|case| {
                let messages = case["messages"].as_array().unwrap();
                let texts: Vec<_> = messages.iter().map(|message| &message["text"]).collect();
                json!([case["number"], case["state"], case["notes"], texts])
            })
            .collect()
    }

    async fn id_of(&self, text: &str) -> String {
        let all = self.cases().await;
        let mut messages = all["cases"]
            .as_array()
            .unwrap()
            .iter()
            .flat_map(|case| case["messages"].as_array().unwrap());
        let message = messages.find(|message| message["text"] == text).unwrap();
        message["id"].as_str().unwrap().to_owned()
    }

    fn write_message(&self, account: &str, id: &str, message: &Value) {
        let account = hex::encode(Sha256::digest(account));
        let folder = self.data().join(account).join("feedback");
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join(format!("{id}.json")), message.to_string()).unwrap();
    }
}

#[tokio::test]
async fn a_case_keeps_its_status_and_notes() {
    let mut preview = Preview::administered(&json!({}));
    preview
        .send_feedback(&preview.bob, "The board flips.")
        .await;
    let case = json!({"state":"waitingForPlayer","notes":"Asked for the browser.\nNo answer yet."});
    let changed = preview.on_cases("PUT", "/1", &case, StatusCode::OK).await;
    let expected = [json!([
        1,
        "waitingForPlayer",
        "Asked for the browser.\nNo answer yet.",
        ["The board flips."]
    ])];
    assert_eq!(changed, preview.cases().await);
    assert_eq!(preview.outline().await, expected);
    preview.configure(&json!({}));
    assert_eq!(preview.outline().await, expected);
}

#[tokio::test]
async fn messages_about_the_same_thing_share_one_case_and_can_leave_it_again() {
    let preview = Preview::administered(&json!({}));
    preview.write_message(
        "bob",
        OLD,
        &json!({"text":"It flips.","app":"web","done":false}),
    );
    assert_eq!(
        preview.outline().await,
        [json!([1, "new", "", ["It flips."]])]
    );
    preview.send_feedback(&preview.alice, "Mine too.").await;
    for (path, state, notes) in [("/1", "inProgress", "Safari?"), ("/2", "new", "Firefox!")] {
        let case = json!({"state":state,"notes":notes});
        preview.on_cases("PUT", path, &case, StatusCode::OK).await;
    }
    let second = preview.id_of("Mine too.").await;
    let path = format!("/1/messages/{second}");
    let joined = [json!([
        1,
        "inProgress",
        "Safari?\n\nFirefox!",
        ["It flips.", "Mine too."]
    ])];
    for _ in 0..2 {
        preview
            .on_cases("PUT", &path, &Value::Null, StatusCode::OK)
            .await;
        assert_eq!(preview.outline().await, joined);
    }
    assert_eq!(
        fs::read_to_string(preview.data().join("cases/2.json")).unwrap(),
        r#"{"state":"done","notes":""}"#
    );

    // The old number may stand in an email or in notes, so nothing else gets it.
    let separated = json!({"message":second});
    let own = [
        json!([3, "inProgress", "", ["Mine too."]]),
        json!([1, "inProgress", "Safari?\n\nFirefox!", ["It flips."]]),
    ];
    for _ in 0..2 {
        preview
            .on_cases("POST", "", &separated, StatusCode::OK)
            .await;
        assert_eq!(preview.outline().await, own);
    }
    preview.send_feedback(&preview.bob, "New").await;
    assert_eq!(preview.outline().await[0], json!([4, "new", "", ["New"]]));
}

#[tokio::test]
async fn a_move_that_stopped_halfway_does_not_repeat_the_notes() {
    // The server stopped after it had joined the notes and before it moved the message.
    for joined in ["Firefox!", "Safari?\n\nFirefox!"] {
        let preview = Preview::administered(&json!({}));
        preview.send_feedback(&preview.bob, "It flips.").await;
        preview.send_feedback(&preview.alice, "Mine too.").await;
        for (path, notes) in [("/1", joined), ("/2", "Firefox!")] {
            let case = json!({"state":"inProgress","notes":notes});
            preview.on_cases("PUT", path, &case, StatusCode::OK).await;
        }
        let path = format!("/1/messages/{}", preview.id_of("Mine too.").await);
        preview
            .on_cases("PUT", &path, &Value::Null, StatusCode::OK)
            .await;
        let texts = preview.outline().await;
        assert_eq!(texts.len(), 1);
        assert_eq!(texts[0][2], joined);
    }
}

#[tokio::test]
async fn messages_from_before_the_cases_get_a_case_in_their_order() {
    let mut preview = Preview::administered(&json!({}));
    for (account, seconds, text, done) in [
        ("bob", 100, "Third", false),
        ("alice", 200, "Second", true),
        ("bob", 300, "First", false),
    ] {
        let id = format!("{}-0123abcd", now() - seconds);
        preview.write_message(account, &id, &json!({"text":text,"app":"web","done":done}));
    }
    for _ in 0..2 {
        assert_eq!(
            preview.outline().await,
            [
                json!([3, "new", "", ["Third"]]),
                json!([2, "done", "", ["Second"]]),
                json!([1, "new", "", ["First"]])
            ]
        );
        preview.configure(&json!({}));
    }
}

#[tokio::test]
async fn a_case_goes_a_year_after_its_newest_message() {
    let mut preview = Preview::administered(&json!({}));
    let arrived = |days: u64, minutes: u64| {
        let time = now() - days * 24 * 60 * 60 - minutes * 60;
        format!("{time}-0123abcd")
    };
    for (account, id, case, text) in [
        ("alice", arrived(400, 0), 1, "Old question"),
        ("bob", arrived(364, 0), 1, "Newer answer"),
        ("alice", arrived(800, 0), 2, "Very old"),
        ("bob", arrived(365, 5), 2, "Just too old"),
        ("bob", arrived(364, 23 * 60), 3, "Just young enough"),
    ] {
        preview.write_message(account, &id, &json!({"text":text,"app":"web","case":case}));
    }
    fs::create_dir_all(preview.data().join("cases")).unwrap();
    for (number, state) in [(1, "done"), (2, "waitingForPlayer"), (3, "new")] {
        fs::write(
            preview.data().join(format!("cases/{number}.json")),
            json!({"state":state,"notes":"About Bob"}).to_string(),
        )
        .unwrap();
    }
    preview.configure(&json!({}));
    assert_eq!(
        preview.outline().await,
        [
            json!([1, "done", "About Bob", ["Old question", "Newer answer"]]),
            json!([3, "new", "About Bob", ["Just young enough"]])
        ]
    );
    let kept = fs::read_dir(preview.data().join(hex::encode(Sha256::digest("alice"))))
        .unwrap()
        .flat_map(|folder| fs::read_dir(folder.unwrap().path()).unwrap())
        .count();
    assert_eq!(kept, 1);
    assert_eq!(
        fs::read_to_string(preview.data().join("cases/2.json")).unwrap(),
        r#"{"state":"done","notes":""}"#
    );
    preview.send_feedback(&preview.bob, "Another").await;
    assert_eq!(
        preview.outline().await[0],
        json!([4, "new", "", ["Another"]])
    );
}

#[tokio::test]
async fn a_message_from_before_the_cases_goes_a_year_after_its_arrival() {
    let mut preview = Preview::administered(&json!({}));
    for (days, text) in [(366, "Too old"), (300, "Young enough")] {
        let id = format!("{}-0123abcd", now() - days * 24 * 60 * 60);
        preview.write_message("bob", &id, &json!({"text":text,"app":"web","done":true}));
    }
    preview.configure(&json!({}));
    assert_eq!(
        preview.outline().await,
        [json!([2, "done", "", ["Young enough"]])]
    );
}

#[tokio::test]
async fn a_change_reaches_nothing_but_a_case_with_a_message() {
    let preview = Preview::administered(&json!({}));
    preview.create_analysis().await;
    preview.send_feedback(&preview.bob, "One").await;
    preview.send_feedback(&preview.bob, "Two").await;
    let two = preview.id_of("Two").await;
    preview
        .on_cases(
            "PUT",
            &format!("/1/messages/{two}"),
            &Value::Null,
            StatusCode::OK,
        )
        .await;
    let before = preview.outline().await;

    let case = json!({"state":"done","notes":""});
    let no_case = json!({"error":"Case not found."});
    for path in ["/2", "/3", "/0", "/-1", "/one", "/..%2Fwarning"] {
        let answer = preview
            .on_cases("PUT", path, &case, StatusCode::NOT_FOUND)
            .await;
        assert_eq!(answer, no_case);
    }
    for path in [format!("/2/messages/{two}"), format!("/x/messages/{two}")] {
        let answer = preview
            .on_cases("PUT", &path, &Value::Null, StatusCode::NOT_FOUND)
            .await;
        assert_eq!(answer, no_case);
    }
    for id in [OLD, "account", "..%2Faccount"] {
        let answer = preview
            .on_cases(
                "PUT",
                &format!("/1/messages/{id}"),
                &Value::Null,
                StatusCode::NOT_FOUND,
            )
            .await;
        assert_eq!(answer, json!({"error":"Feedback not found."}));
    }
    for body in [
        json!({"state":"lost","notes":""}),
        json!({"state":"done"}),
        json!({"state":"done","notes":"","number":4}),
    ] {
        let answer = preview
            .on_cases("PUT", "/1", &body, StatusCode::UNPROCESSABLE_ENTITY)
            .await;
        assert_eq!(answer, json!({"error":"Invalid case."}));
    }
    assert_eq!(preview.outline().await, before);
}

#[tokio::test]
async fn notes_hold_ten_thousand_characters_also_when_two_cases_become_one() {
    let preview = Preview::administered(&json!({}));
    preview.send_feedback(&preview.bob, "One").await;
    preview.send_feedback(&preview.bob, "Two").await;
    let too_long =
        json!({"error":"The notes of a case hold at most 10,000 characters. Shorten them."});
    for length in [10_001, 200_000] {
        let case = json!({"state":"new","notes":"a".repeat(length)});
        let answer = preview
            .on_cases("PUT", "/1", &case, StatusCode::PAYLOAD_TOO_LARGE)
            .await;
        assert_eq!(answer, too_long);
    }
    for (path, notes) in [("/1", "♞".repeat(10_000)), ("/2", "a".into())] {
        let case = json!({"state":"new","notes":notes});
        preview.on_cases("PUT", path, &case, StatusCode::OK).await;
    }
    let before = preview.cases().await;
    let path = format!("/1/messages/{}", preview.id_of("Two").await);
    let answer = preview
        .on_cases("PUT", &path, &Value::Null, StatusCode::PAYLOAD_TOO_LARGE)
        .await;
    assert_eq!(answer, too_long);
    assert_eq!(preview.cases().await, before);
}

#[tokio::test]
async fn a_damaged_case_still_shows_its_messages() {
    let preview = Preview::administered(&json!({}));
    preview.send_feedback(&preview.bob, "Intact").await;
    fs::write(preview.data().join("cases/1.json"), "{\"state").unwrap();
    assert_eq!(preview.outline().await, [json!([1, "new", "", ["Intact"]])]);
    assert_eq!(
        preview.cases().await["warning"],
        "Some feedback or notes are hidden because their file is damaged."
    );
}

#[tokio::test]
async fn the_notes_go_with_the_last_account_of_their_case() {
    let preview =
        Preview::administered(&json!({"workos":{"clientId":"client_preview"},"signUp":"open"}));
    let id = super::storage::ONE;
    let browser = preview.login("One").await;
    for _ in 0..2 {
        let mut request = browser.save("");
        *request.uri_mut() = "/api/feedback".parse().unwrap();
        *request.body_mut() = Body::from(r#"{"text":"Hello","app":"web"}"#);
        preview.api(request, StatusCode::OK).await;
    }
    preview.send_feedback(&preview.bob, "Me too").await;
    for path in ["/1", "/2"] {
        let case = json!({"state":"new","notes":"Alice wrote before."});
        preview.on_cases("PUT", path, &case, StatusCode::OK).await;
    }
    let path = format!("/2/messages/{}", preview.id_of("Me too").await);
    preview
        .on_cases("PUT", &path, &Value::Null, StatusCode::OK)
        .await;

    let account = format!("/api/admin/accounts/{id}");
    let block = json!({"state":"blocked","storageBytes":0});
    for (method, body) in [("PUT", block), ("DELETE", Value::Null)] {
        let request = Preview::with_body(method, &account, &preview.alice, &body);
        preview.api(request, StatusCode::OK).await;
    }
    assert_eq!(
        fs::read_to_string(preview.data().join("cases/1.json")).unwrap(),
        r#"{"state":"done","notes":""}"#
    );
    assert_eq!(
        preview.outline().await,
        [json!([
            2,
            "new",
            "Alice wrote before.\n\nA player of this case deleted their account. \
             Remove what the notes say about them.",
            ["Me too"]
        ])]
    );
}

#[tokio::test]
async fn the_notes_of_a_damaged_message_come_back_with_it() {
    let preview = Preview::administered(&json!({}));
    preview.write_message("bob", OLD, &json!({"text":"It flips.","app":"web"}));
    let case = json!({"state":"inProgress","notes":"Safari?"});
    preview.cases().await;
    preview.on_cases("PUT", "/1", &case, StatusCode::OK).await;
    let shown = preview.outline().await;
    let message = preview
        .data()
        .join(hex::encode(Sha256::digest("bob")))
        .join(format!("feedback/{OLD}.json"));
    let intact = fs::read(&message).unwrap();
    fs::write(&message, "{").unwrap();
    assert_eq!(
        preview.cases().await,
        json!({
            "cases":[],
            "warning":"Some feedback or notes are hidden because their file is damaged."
        })
    );
    fs::write(&message, intact).unwrap();
    assert_eq!(preview.outline().await, shown);
}

#[tokio::test]
async fn only_an_administrator_reads_and_changes_cases() {
    let preview = Preview::administered(&json!({}));
    preview.send_feedback(&preview.bob, "Mine").await;
    let before = preview.cases().await;
    let id = preview.id_of("Mine").await;
    let case = json!({"state":"done","notes":""});
    for (method, path, body) in [
        ("GET", String::new(), Value::Null),
        ("POST", String::new(), json!({"message":id})),
        ("PUT", "/1".into(), case),
        ("PUT", format!("/1/messages/{id}"), Value::Null),
    ] {
        let request = Preview::with_body(method, &format!("{CASES}{path}"), &preview.bob, &body);
        assert_eq!(
            preview.api(request, StatusCode::FORBIDDEN).await,
            json!({"error":"Only for administrators."})
        );
    }
    assert_eq!(preview.cases().await, before);
}
