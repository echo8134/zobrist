use std::fs;
use std::path::PathBuf;
use std::thread;
use std::time::{Duration, UNIX_EPOCH};

use axum::body::Body;
use axum::http::StatusCode;
use serde_json::{Value, json};

use super::Preview;
use super::mail::Resend;
use super::storage::ONE;
use crate::workos::now;

const DAY: u64 = 24 * 60 * 60;

impl Preview {
    async fn bob_sends_unnamed(&self, text: &str, status: StatusCode) -> Value {
        let body = json!({"text":text,"app":"web","version":"0.6.0","anonymous":true});
        let request = Self::with_body("POST", "/api/feedback", &self.bob, &body);
        self.api(request, status).await
    }

    /// The names and contents of all files that the server keeps.
    fn files(&self) -> Vec<(PathBuf, String)> {
        let mut folders = vec![self.data()];
        let mut files = Vec::new();
        while let Some(folder) = folders.pop() {
            for entry in fs::read_dir(folder).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    folders.push(path);
                } else {
                    let text = fs::read_to_string(&path).unwrap();
                    files.push((path, text));
                }
            }
        }
        files
    }

    /// Makes all messages without a name older. Returns their IDs.
    fn let_days_pass(&self, days: u64) -> Vec<String> {
        let mut ids = Vec::new();
        for entry in fs::read_dir(self.data().join("anonymous")).unwrap() {
            let path = entry.unwrap().path();
            let mut message: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
            message["day"] = (message["day"].as_u64().unwrap() - days).into();
            fs::write(&path, message.to_string()).unwrap();
            ids.push(path.file_stem().unwrap().to_str().unwrap().to_owned());
        }
        ids.sort();
        ids
    }

    /// The server delivers by itself soon after its start.
    async fn expect_cases(&self, expected: Value) {
        for _ in 0..100 {
            if self.cases().await == expected {
                return;
            }
            thread::sleep(Duration::from_millis(50));
        }
        assert_eq!(self.cases().await, expected);
    }
}

#[tokio::test]
async fn a_message_without_a_name_keeps_only_its_day_and_arrives_on_the_next_one() {
    let resend = Resend::default();
    let mut preview = Preview::with_email(&resend);
    preview.turn_on().await;
    resend.take();
    let day = now() / DAY;
    preview
        .bob_sends_unnamed("I would rather not say.", StatusCode::OK)
        .await;
    let files = preview.files();
    let mut messages = files.iter().filter(|(_, text)| text.contains("rather not"));
    let (path, message) = messages.next().unwrap();
    assert!(messages.next().is_none());
    assert_eq!(path.parent().unwrap(), preview.data().join("anonymous"));
    assert_eq!(path.file_stem().unwrap().len(), 16);
    let start = UNIX_EPOCH + Duration::from_secs(day * DAY);
    assert_eq!(fs::metadata(path).unwrap().modified().unwrap(), start);
    #[cfg(unix)]
    assert_eq!(
        fs::metadata(path.parent().unwrap())
            .unwrap()
            .modified()
            .unwrap(),
        start
    );
    assert_eq!(
        serde_json::from_str::<Value>(message).unwrap(),
        json!({"text":"I would rather not say.","app":"web","version":"0.6.0",
               "day":day,"notEmailed":true})
    );
    assert!(files.iter().all(|(_, text)| !text.contains("bob")));

    // Nobody sees on the same day that a message came.
    resend.attach(&mut preview);
    thread::sleep(Duration::from_millis(200));
    assert_eq!(preview.cases().await, json!({"cases":[]}));
    assert_eq!(resend.take(), Vec::<Value>::new());

    let ids = preview.let_days_pass(1);
    resend.attach(&mut preview);
    let expected = json!({"cases":[{"number":1,"state":"new","notes":"","messages":[{
        "id":ids[0],"time":(day - 1) * DAY,"app":"web","version":"0.6.0",
        "text":"I would rather not say."
    }]}]});
    preview.expect_cases(expected.clone()).await;
    assert_eq!(
        resend.take(),
        [json!({
            "from":"Zobrist feedback <no-reply@example.test>",
            "to":["team@example.test"],
            "subject":"Case 1: feedback without a name",
            "text":"I would rather not say.\n\nNobody can answer it.\nWeb 0.6.0"
        })]
    );
    resend.attach(&mut preview);
    preview.expect_cases(expected).await;
    assert_eq!(resend.take(), Vec::<Value>::new());
}

#[tokio::test]
async fn the_next_start_finishes_a_message_that_the_server_was_saving() {
    let mut preview = Preview::administered(&json!({}));
    preview
        .bob_sends_unnamed("I would rather not say.", StatusCode::OK)
        .await;
    let start = UNIX_EPOCH + Duration::from_secs(now() / DAY * DAY);
    let folder = preview.data().join("anonymous");
    let file = fs::read_dir(&folder).unwrap().next().unwrap().unwrap();
    let path = file.path();
    fs::write(&path, fs::read(&path).unwrap()).unwrap();
    let time = || fs::metadata(&path).unwrap().modified().unwrap();
    assert_ne!(time(), start);
    preview.configure(&json!({}));
    for _ in 0..100 {
        if time() == start {
            break;
        }
        thread::sleep(Duration::from_millis(50));
    }
    assert_eq!(time(), start);
}

#[tokio::test]
async fn a_message_without_a_name_goes_a_year_after_its_day() {
    let mut preview = Preview::administered(&json!({}));
    preview
        .bob_sends_unnamed("I would rather not say.", StatusCode::OK)
        .await;
    let ids = preview.let_days_pass(364);
    let expected = json!({"cases":[{"number":1,"state":"new","notes":"","messages":[{
        "id":ids[0],"time":(now() / DAY - 364) * DAY,"app":"web","version":"0.6.0",
        "text":"I would rather not say."
    }]}]});
    for _ in 0..2 {
        preview.configure(&json!({}));
        preview.expect_cases(expected.clone()).await;
    }
    preview.let_days_pass(2);
    preview.configure(&json!({}));
    assert_eq!(preview.cases().await, json!({"cases":[]}));
    let files = preview.files();
    assert!(
        files
            .iter()
            .all(|(_, text)| !text.contains("I would rather not say."))
    );
}

#[tokio::test]
async fn the_messages_of_a_day_arrive_in_the_order_of_their_random_ids() {
    let mut preview = Preview::administered(&json!({}));
    for number in 1..=5 {
        preview
            .bob_sends_unnamed(&format!("Number {number}"), StatusCode::OK)
            .await;
    }
    assert_eq!(
        preview
            .bob_sends_unnamed("Number 6", StatusCode::TOO_MANY_REQUESTS)
            .await,
        json!({"error":"You sent 5 messages without your name today. Try again tomorrow."})
    );
    let named = json!({"text":"With my name","app":"web"});
    for code in [&preview.bob, &preview.alice] {
        let request = Preview::with_body("POST", "/api/feedback", code, &named);
        preview.api(request, StatusCode::OK).await;
    }
    let ids = preview.let_days_pass(1);
    assert_eq!(ids.len(), 5);
    preview.configure(&json!({}));
    let mut arrived = Vec::new();
    for _ in 0..100 {
        let all = preview.cases().await;
        let cases = all["cases"].as_array().unwrap();
        arrived = cases
            .iter()
            .filter(|case| case["messages"][0]["account"].is_null())
            .map(|case| (case["number"].clone(), case["messages"][0]["id"].clone()))
            .collect();
        if arrived.len() == 5 {
            break;
        }
        thread::sleep(Duration::from_millis(50));
    }
    arrived.reverse();
    let expected: Vec<_> = (3..)
        .zip(ids)
        .map(|(n, id)| (json!(n), json!(id)))
        .collect();
    assert_eq!(arrived, expected);
}

#[tokio::test]
async fn an_administrator_deletes_a_message_without_a_name_and_only_such_a_message() {
    let mut preview = Preview::administered(&json!({}));
    let named = json!({"text":"It flips.","app":"web"});
    let request = Preview::with_body("POST", "/api/feedback", &preview.bob, &named);
    preview.api(request, StatusCode::OK).await;
    preview
        .bob_sends_unnamed("I am Bob from the club.", StatusCode::OK)
        .await;
    let id = &preview.let_days_pass(1)[0];
    preview.configure(&json!({}));
    for _ in 0..100 {
        if preview.cases().await["cases"].as_array().unwrap().len() == 2 {
            break;
        }
        thread::sleep(Duration::from_millis(50));
    }
    let before = preview.cases().await;
    let with_name = before["cases"][0]["messages"][0]["id"].as_str().unwrap();
    let notes = json!({"state":"new","notes":"Bob?"});
    let request = Preview::with_body("PUT", "/api/admin/cases/2", &preview.alice, &notes);
    let before = preview.api(request, StatusCode::OK).await;

    let delete = |code: &str, number: u32, id: &str| {
        let path = format!("/api/admin/cases/{number}/messages/{id}");
        Preview::with_body("DELETE", &path, code, &Value::Null)
    };
    let refused = delete(&preview.bob, 2, id);
    preview.api(refused, StatusCode::FORBIDDEN).await;
    for (number, id) in [(1, with_name), (1, id), (2, "0123456789abcdef")] {
        let refused = delete(&preview.alice, number, id);
        assert_eq!(
            preview.api(refused, StatusCode::NOT_FOUND).await,
            json!({"error":"Feedback not found."})
        );
    }
    assert_eq!(preview.cases().await, before);

    let after = preview
        .api(delete(&preview.alice, 2, id), StatusCode::OK)
        .await;
    assert_eq!(after, json!({"cases":[before["cases"][0]]}));
    assert_eq!(
        fs::read_to_string(preview.data().join("cases/2.json")).unwrap(),
        r#"{"state":"done","notes":""}"#
    );
    assert!(
        preview
            .files()
            .iter()
            .all(|(_, text)| !text.contains("the club"))
    );
    let log = preview
        .get("/api/admin/log", &preview.alice, StatusCode::OK)
        .await;
    let time = &log["entries"][0]["time"];
    assert_eq!(
        log["entries"],
        json!([{"time":time,"by":"alice","kind":"feedbackDeleted","case":2}])
    );
}

#[tokio::test]
async fn a_message_without_a_name_outlives_its_account_and_can_join_a_case() {
    let settings = json!({"workos":{"clientId":"client_preview"},"signUp":"open"});
    let mut preview = Preview::administered(&settings);
    let mut request = preview.login("One").await.save("");
    *request.uri_mut() = "/api/feedback".parse().unwrap();
    *request.body_mut() = Body::from(r#"{"text":"Me too","app":"web","anonymous":true}"#);
    preview.api(request, StatusCode::OK).await;
    let account = format!("/api/admin/accounts/{ONE}");
    let block = json!({"state":"blocked","storageBytes":0});
    for (method, body) in [("PUT", block), ("DELETE", Value::Null)] {
        let request = Preview::with_body(method, &account, &preview.alice, &body);
        preview.api(request, StatusCode::OK).await;
    }

    let id = &preview.let_days_pass(1)[0];
    let named = json!({"text":"It flips.","app":"web"});
    let request = Preview::with_body("POST", "/api/feedback", &preview.bob, &named);
    preview.api(request, StatusCode::OK).await;
    preview.configure(&json!({}));
    for _ in 0..100 {
        if preview.cases().await["cases"].as_array().unwrap().len() == 2 {
            break;
        }
        thread::sleep(Duration::from_millis(50));
    }
    let path = format!("/api/admin/cases/1/messages/{id}");
    let request = Preview::with_body("PUT", &path, &preview.alice, &Value::Null);
    let joined = preview.api(request, StatusCode::OK).await;
    assert_eq!(joined["cases"].as_array().unwrap().len(), 1);
    let messages = &joined["cases"][0]["messages"];
    assert_eq!(messages[0]["text"], "Me too");
    assert_eq!(messages[0].get("account"), None);
    assert_eq!(messages[1]["text"], "It flips.");
    assert_eq!(messages[1]["account"]["name"], "Bob");
}
