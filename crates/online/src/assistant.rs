//! Conversations with a language model that the player pays for.
//!
//! An answer can take minutes, so these requests do not wait for the chess sites, and the chess
//! sites do not wait for them.

use std::io::{BufRead, BufReader, Read as _};
use std::ops::ControlFlow;
use std::time::Duration;

use reqwest::blocking::{Client, RequestBuilder, Response};
use reqwest::header::ACCEPT;
use serde_json::{Value, json};

use super::{REQUEST_TIMEOUT, origin};

const ANSWER_TIMEOUT: Duration = Duration::from_mins(15);
const MAX_ANSWER_BYTES: u64 = 16 << 20;
const MAX_LIST_BYTES: u64 = 4 << 20;
const MAX_ERROR_BYTES: u64 = 64 << 10;
const MAX_ERROR_CHARACTERS: usize = 300;
const ANTHROPIC_VERSION: &str = "2026-10-21";
/// What the model thinks counts too, so a short limit would cut answers off.
const ANTHROPIC_ANSWER_TOKENS: u32 = 32_000;

/// A company whose models the player can use with an account of their own.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum AssistantProvider {
    /// Claude, through the Messages API.
    Anthropic,
    /// GPT, through the Responses API.
    OpenAi,
}

/// The key that lets this device spend the player's credit.
///
/// It has no text form, so it cannot slip into a message or a log.
///
/// ```compile_fail
/// let key = zobrist_online::ApiKey::new("sample").unwrap();
/// println!("{key:?}");
/// ```
#[derive(Clone)]
pub struct ApiKey(String);

impl ApiKey {
    /// Accepts what a provider can have issued: visible ASCII without a space inside.
    #[must_use]
    pub fn new(typed: &str) -> Option<Self> {
        let key = typed.trim();
        (!key.is_empty() && key.len() <= 1024 && key.bytes().all(|byte| byte.is_ascii_graphic()))
            .then(|| Self(key.to_owned()))
    }

    /// The key itself, for the key store of the system and for nothing else.
    #[must_use]
    pub fn secret(&self) -> &str {
        &self.0
    }
}

/// A model that the player's account can use.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AssistantModel {
    /// What a request calls the model.
    pub id: String,
    /// What the provider calls it.
    pub name: String,
}

/// A question that has an answer, both as the player saw them.
#[derive(Clone, Copy, Debug)]
pub struct AnsweredQuestion<'a> {
    /// What the player asked.
    pub question: &'a str,
    /// What the model wrote.
    pub answer: &'a str,
}

/// Why there is no answer, or only the start of one.
#[derive(Debug, Eq, PartialEq)]
pub enum AssistantError {
    /// The provider does not accept the key.
    KeyRefused,
    /// No connection, or no answer in time.
    Unreachable,
    /// The connection ended in the middle of the answer.
    Interrupted,
    /// The model declined to answer.
    Declined,
    /// The answer reached the longest length that the model may write.
    CutOff,
    /// The provider gave this reason.
    Provider(String),
}

impl std::fmt::Display for AssistantError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(match self {
            Self::KeyRefused => "The provider does not accept this API key.",
            Self::Unreachable => {
                "Could not reach the provider. Check your connection and try again."
            }
            Self::Interrupted => "The connection ended before the answer was complete.",
            Self::Declined => "The model declined to answer this.",
            Self::CutOff => "The answer reached the longest length this model may write.",
            Self::Provider(reason) => reason,
        })
    }
}

impl std::error::Error for AssistantError {}

impl From<AssistantError> for std::io::Error {
    fn from(error: AssistantError) -> Self {
        Self::other(error)
    }
}

/// The models of the account that can hold a conversation, newest first.
/// The answer also proves that the provider accepts the key.
pub fn list_assistant_models(
    provider: AssistantProvider,
    key: &ApiKey,
) -> Result<Vec<AssistantModel>, AssistantError> {
    let path = match provider {
        AssistantProvider::Anthropic => "/v1/models?limit=1000",
        AssistantProvider::OpenAi => "/v1/models",
    };
    let client = client()?;
    let request = client.get(format!("{}{path}", host(provider)?));
    let response = send(request.timeout(REQUEST_TIMEOUT), provider, key)?;
    let list: Value = serde_json::from_reader(response.take(MAX_LIST_BYTES))
        .map_err(|_| AssistantError::Interrupted)?;
    Ok(read_models(provider, &list))
}

/// Asks the model and hands over its answer piece by piece, until it is complete or
/// `on_text` breaks off. While the model thinks, `on_text` gets empty text, so that a player who
/// stops then does not pay for the rest.
pub fn ask_assistant(
    provider: AssistantProvider,
    key: &ApiKey,
    model: &str,
    instructions: &str,
    earlier: &[AnsweredQuestion<'_>],
    question: &str,
    on_text: impl FnMut(&str) -> ControlFlow<()>,
) -> Result<(), AssistantError> {
    let (path, body) = question_body(provider, model, instructions, earlier, question);
    let client = client()?;
    let request = client
        .post(format!("{}{path}", host(provider)?))
        .timeout(ANSWER_TIMEOUT)
        .header(ACCEPT, "text/event-stream")
        .header("content-type", "application/json")
        .body(body.to_string());
    let response = send(request, provider, key)?;
    read_answer(
        provider,
        key,
        BufReader::new(response.take(MAX_ANSWER_BYTES)),
        on_text,
    )
}

fn host(provider: AssistantProvider) -> Result<String, AssistantError> {
    origin(match provider {
        AssistantProvider::Anthropic => "https://api.anthropic.com",
        AssistantProvider::OpenAi => "https://api.openai.com",
    })
    .map_err(|_| AssistantError::Unreachable)
}

fn client() -> Result<Client, AssistantError> {
    let client = Client::builder()
        .user_agent("zobrist")
        .connect_timeout(REQUEST_TIMEOUT)
        // A redirect would carry the key to another address.
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never());
    #[cfg(feature = "fixture")]
    let client = client.no_proxy();
    client.build().map_err(|_| AssistantError::Unreachable)
}

fn send(
    request: RequestBuilder,
    provider: AssistantProvider,
    key: &ApiKey,
) -> Result<Response, AssistantError> {
    let request = match provider {
        AssistantProvider::Anthropic => request
            .header("anthropic-version", ANTHROPIC_VERSION)
            .header("x-api-key", key.secret()),
        AssistantProvider::OpenAi => request.bearer_auth(key.secret()),
    };
    let response = request.send().map_err(|_| AssistantError::Unreachable)?;
    let status = response.status();
    if status.is_success() {
        return Ok(response);
    }
    if status == reqwest::StatusCode::UNAUTHORIZED {
        return Err(AssistantError::KeyRefused);
    }
    // Without a readable body the error still has a status.
    let body: Value = serde_json::from_reader(response.take(MAX_ERROR_BYTES)).unwrap_or_default();
    Err(reason(&body["error"], key).unwrap_or_else(|| {
        AssistantError::Provider(format!(
            "The provider answered with error {}. Try again later.",
            status.as_u16()
        ))
    }))
}

/// The provider's own words, such as that the credit is used up.
fn reason(error: &Value, key: &ApiKey) -> Option<AssistantError> {
    let message = error["message"].as_str()?.trim();
    if message.is_empty() || message.contains(key.secret()) {
        return None;
    }
    let mut short: String = message.chars().take(MAX_ERROR_CHARACTERS).collect();
    if short.len() < message.len() {
        short.push('…');
    }
    Some(AssistantError::Provider(short))
}

fn read_models(provider: AssistantProvider, list: &Value) -> Vec<AssistantModel> {
    let mut models: Vec<_> = list["data"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|model| {
            let id = model["id"].as_str()?;
            match provider {
                AssistantProvider::Anthropic => {
                    let name = model["display_name"].as_str().unwrap_or(id);
                    // The dates have one format, so their text sorts like the time.
                    let created = model["created_at"].as_str().unwrap_or_default().to_owned();
                    Some((created, id, name))
                }
                AssistantProvider::OpenAi => converses(id).then(|| {
                    let created = model["created"].as_u64().unwrap_or_default();
                    (format!("{created:020}"), id, id)
                }),
            }
        })
        .collect();
    models.sort_by(|left, right| right.0.cmp(&left.0).then_with(|| left.1.cmp(right.1)));
    models
        .into_iter()
        .map(|(_, id, name)| AssistantModel {
            id: id.to_owned(),
            name: name.to_owned(),
        })
        .collect()
}

/// `OpenAI` lists the models for speech, pictures and search under the same address and says
/// nothing about their purpose except in the name.
fn converses(id: &str) -> bool {
    id.starts_with("gpt-")
        && ![
            "audio",
            "codex",
            "image",
            "instruct",
            "live",
            "realtime",
            "search",
            "transcribe",
            "tts",
        ]
        .iter()
        .any(|purpose| id.split('-').any(|part| part == *purpose))
}

fn question_body(
    provider: AssistantProvider,
    model: &str,
    instructions: &str,
    earlier: &[AnsweredQuestion<'_>],
    question: &str,
) -> (&'static str, Value) {
    let mut messages: Vec<_> = earlier
        .iter()
        .flat_map(|turn| {
            [
                json!({"role": "user", "content": turn.question}),
                json!({"role": "assistant", "content": turn.answer}),
            ]
        })
        .collect();
    messages.push(json!({"role": "user", "content": question}));
    match provider {
        AssistantProvider::Anthropic => (
            "/v1/messages",
            json!({
                "model": model,
                "max_tokens": ANTHROPIC_ANSWER_TOKENS,
                "stream": true,
                "system": instructions,
                "messages": messages,
            }),
        ),
        AssistantProvider::OpenAi => (
            "/v1/responses",
            json!({
                "model": model,
                "stream": true,
                "store": false,
                "instructions": instructions,
                "input": messages,
            }),
        ),
    }
}

enum Step<'a> {
    Text(&'a str),
    Complete,
    Failed(AssistantError),
    Other,
}

fn read_answer(
    provider: AssistantProvider,
    key: &ApiKey,
    stream: impl BufRead,
    mut on_text: impl FnMut(&str) -> ControlFlow<()>,
) -> Result<(), AssistantError> {
    for line in stream.lines() {
        let line = line.map_err(|_| AssistantError::Interrupted)?;
        // Both providers write each event as one line of data and repeat its name inside.
        let Some(data) = line.strip_prefix("data:") else {
            continue;
        };
        let event: Value = serde_json::from_str(data).map_err(|_| AssistantError::Interrupted)?;
        let step = match provider {
            AssistantProvider::Anthropic => anthropic_step(&event, key),
            AssistantProvider::OpenAi => openai_step(&event, key),
        };
        let text = match step {
            Step::Text(text) => text,
            Step::Other => "",
            Step::Complete => return Ok(()),
            Step::Failed(error) => return Err(error),
        };
        if on_text(text).is_break() {
            return Ok(());
        }
    }
    Err(AssistantError::Interrupted)
}

fn failed(error: &Value, key: &ApiKey) -> Step<'static> {
    Step::Failed(reason(error, key).unwrap_or(AssistantError::Interrupted))
}

fn anthropic_step<'a>(event: &'a Value, key: &ApiKey) -> Step<'a> {
    match event["type"].as_str() {
        Some("content_block_delta") => event["delta"]["text"]
            .as_str()
            .map_or(Step::Other, Step::Text),
        Some("message_delta") => match event["delta"]["stop_reason"].as_str() {
            Some("refusal") => Step::Failed(AssistantError::Declined),
            Some("max_tokens" | "model_context_window_exceeded") => {
                Step::Failed(AssistantError::CutOff)
            }
            _ => Step::Other,
        },
        Some("message_stop") => Step::Complete,
        Some("error") => failed(&event["error"], key),
        _ => Step::Other,
    }
}

fn openai_step<'a>(event: &'a Value, key: &ApiKey) -> Step<'a> {
    match event["type"].as_str() {
        // A refusal is a sentence that the model wrote for the player.
        Some("response.output_text.delta" | "response.refusal.delta") => {
            event["delta"].as_str().map_or(Step::Other, Step::Text)
        }
        Some("response.completed") => Step::Complete,
        Some("response.incomplete") => Step::Failed(
            match event["response"]["incomplete_details"]["reason"].as_str() {
                Some("content_filter") => AssistantError::Declined,
                _ => AssistantError::CutOff,
            },
        ),
        Some("response.failed") => failed(&event["response"]["error"], key),
        Some("error") => failed(event, key),
        _ => Step::Other,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key() -> ApiKey {
        ApiKey::new("sample-key").unwrap()
    }

    fn read(provider: AssistantProvider, stream: &str) -> (String, Result<(), AssistantError>) {
        let mut answer = String::new();
        let end = read_answer(provider, &key(), stream.as_bytes(), |text| {
            answer.push_str(text);
            ControlFlow::Continue(())
        });
        (answer, end)
    }

    #[test]
    fn a_key_is_one_visible_word() {
        assert_eq!(ApiKey::new(" sample-key\n").unwrap().secret(), "sample-key");
        for typed in ["", "  ", "two words", "line\nbreak", "schlüssel"] {
            assert!(ApiKey::new(typed).is_none(), "{typed:?}");
        }
    }

    #[test]
    fn anthropic_streams_text_and_keeps_its_thinking_out() {
        let stream = r#"event: message_start
data: {"type":"message_start","message":{"id":"msg_1","type":"message","content":[]}}

event: content_block_delta
data: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"Hidden"}}

event: content_block_delta
data: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"The pin "}}

event: ping
data: {"type":"ping"}

event: content_block_delta
data: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"wins a piece."}}

event: message_delta
data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":12}}

event: message_stop
data: {"type":"message_stop"}
"#;
        assert_eq!(
            read(AssistantProvider::Anthropic, stream),
            ("The pin wins a piece.".to_owned(), Ok(()))
        );
    }

    #[test]
    fn openai_streams_text_until_the_response_is_complete() {
        let stream = r#"event: response.created
data: {"type":"response.created","response":{"id":"resp_1","status":"in_progress"}}

event: response.output_text.delta
data: {"type":"response.output_text.delta","item_id":"msg_1","delta":"The pin "}

event: response.output_text.delta
data: {"type":"response.output_text.delta","item_id":"msg_1","delta":"wins a piece."}

event: response.output_text.done
data: {"type":"response.output_text.done","item_id":"msg_1","text":"The pin wins a piece."}

event: response.completed
data: {"type":"response.completed","response":{"id":"resp_1","status":"completed"}}
"#;
        assert_eq!(
            read(AssistantProvider::OpenAi, stream),
            ("The pin wins a piece.".to_owned(), Ok(()))
        );
    }

    #[test]
    fn a_stop_takes_effect_while_the_model_still_thinks() {
        let stream = r#"data: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"Hidden"}}
data: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"Late."}}
"#;
        let mut heard = Vec::new();
        let end = read_answer(
            AssistantProvider::Anthropic,
            &key(),
            stream.as_bytes(),
            |text| {
                heard.push(text.to_owned());
                ControlFlow::Break(())
            },
        );
        assert_eq!((heard, end), (vec![String::new()], Ok(())));
    }

    #[test]
    fn an_answer_that_ends_early_says_why() {
        use AssistantProvider::{Anthropic, OpenAi};
        let provider = |text: &str| AssistantError::Provider(text.to_owned());
        for (from, event, error) in [
            (
                Anthropic,
                r#"{"type":"message_delta","delta":{"stop_reason":"refusal"}}"#,
                AssistantError::Declined,
            ),
            (
                Anthropic,
                r#"{"type":"message_delta","delta":{"stop_reason":"max_tokens"}}"#,
                AssistantError::CutOff,
            ),
            (
                Anthropic,
                r#"{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}"#,
                provider("Overloaded"),
            ),
            (
                OpenAi,
                r#"{"type":"response.incomplete","response":{"incomplete_details":{"reason":"max_output_tokens"}}}"#,
                AssistantError::CutOff,
            ),
            (
                OpenAi,
                r#"{"type":"response.incomplete","response":{"incomplete_details":{"reason":"content_filter"}}}"#,
                AssistantError::Declined,
            ),
            (
                OpenAi,
                r#"{"type":"response.failed","response":{"error":{"code":"server_error","message":"Try later."}}}"#,
                provider("Try later."),
            ),
            (
                OpenAi,
                r#"{"type":"error","code":"server_error","message":"Try later."}"#,
                provider("Try later."),
            ),
            (
                OpenAi,
                r#"{"type":"response.created"}"#,
                AssistantError::Interrupted,
            ),
            (Anthropic, "{", AssistantError::Interrupted),
        ] {
            assert_eq!(
                read(from, &format!("data: {event}\n\n")),
                (String::new(), Err(error)),
                "{event}"
            );
        }
    }

    #[test]
    fn a_reason_from_the_provider_never_repeats_the_key() {
        let shown = |message: &str| reason(&json!({ "message": message }), &key());
        assert_eq!(
            shown("Your credit balance is too low."),
            Some(AssistantError::Provider(
                "Your credit balance is too low.".to_owned()
            ))
        );
        assert_eq!(shown("Unknown key sample-key."), None);
        assert_eq!(shown(" "), None);
        assert_eq!(
            shown(&"é".repeat(301)),
            Some(AssistantError::Provider(format!("{}…", "é".repeat(300))))
        );
    }

    #[test]
    fn models_come_newest_first_and_only_if_they_converse() {
        let model = |id: &str, name: &str| AssistantModel {
            id: id.to_owned(),
            name: name.to_owned(),
        };
        assert_eq!(
            read_models(
                AssistantProvider::Anthropic,
                &json!({"data": [
                    {"id": "claude-old", "display_name": "Claude Old", "created_at": "2025-10-15T00:00:00Z"},
                    {"id": "claude-new", "display_name": "Claude New", "created_at": "2026-11-20T00:00:00Z"},
                ]})
            ),
            [
                model("claude-new", "Claude New"),
                model("claude-old", "Claude Old")
            ]
        );
        assert_eq!(
            read_models(
                AssistantProvider::OpenAi,
                &json!({"data": [
                    {"id": "gpt-5", "created": 1_754_000_000},
                    {"id": "gpt-6-mini", "created": 1_790_000_000},
                    {"id": "gpt-image-2", "created": 1_790_000_001},
                    {"id": "gpt-6-realtime", "created": 1_790_000_002},
                    {"id": "gpt-4o-mini-tts", "created": 1_740_000_000},
                    {"id": "text-embedding-3-small", "created": 1_705_000_000},
                ]})
            ),
            [model("gpt-6-mini", "gpt-6-mini"), model("gpt-5", "gpt-5")]
        );
    }

    #[test]
    fn a_question_carries_the_conversation_and_asks_openai_not_to_store_it() {
        let earlier = [AnsweredQuestion {
            question: "What is a pin?",
            answer: "A piece that cannot move.",
        }];
        let messages = json!([
            {"role": "user", "content": "What is a pin?"},
            {"role": "assistant", "content": "A piece that cannot move."},
            {"role": "user", "content": "And a skewer?"},
        ]);
        assert_eq!(
            question_body(
                AssistantProvider::Anthropic,
                "m",
                "Be brief.",
                &earlier,
                "And a skewer?"
            ),
            (
                "/v1/messages",
                json!({"model": "m", "max_tokens": 32_000, "stream": true,
                    "system": "Be brief.", "messages": messages})
            )
        );
        assert_eq!(
            question_body(
                AssistantProvider::OpenAi,
                "m",
                "Be brief.",
                &earlier,
                "And a skewer?"
            ),
            (
                "/v1/responses",
                json!({"model": "m", "stream": true, "store": false,
                    "instructions": "Be brief.", "input": messages})
            )
        );
    }
}
