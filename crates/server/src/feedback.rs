//! What players tell the people who run the server. Each message is one file in the folder of its
//! account, so it is backed up and removed together with everything else the account stores.

use std::fs;
use std::io::{self, ErrorKind};
use std::ops::Not;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use axum::extract::rejection::JsonRejection;
use axum::extract::{DefaultBodyLimit, State};
use axum::http::StatusCode;
use axum::routing::post;
use axum::{Extension, Json, Router};
use serde::{Deserialize, Serialize};
use tempfile::NamedTempFile;
use tokio::task::spawn_blocking;

use crate::cases::{Cases, Status};
use crate::mail::{Email, Mail};
use crate::storage::{FEEDBACK, Person, Storage};
use crate::{ApiError, User};

pub(super) const TEXT_CHARS: usize = 10_000;
const VERSION_CHARS: usize = 40;
// JSON may write one character as two escapes of six bytes.
pub(super) const BODY_BYTES: usize = TEXT_CHARS * 12 + 1024;
const DAY: u64 = 24 * 60 * 60;
/// Feedback does not count towards the storage limit, so its number is limited instead.
const MESSAGES_A_DAY: usize = 20;

const TOO_LONG: ApiError = ApiError(
    StatusCode::PAYLOAD_TOO_LARGE,
    "Your feedback is longer than 10,000 characters. Shorten it.",
);
const NOT_SAVED: ApiError = ApiError(
    StatusCode::INTERNAL_SERVER_ERROR,
    "Your feedback was not saved. Try again.",
);

#[derive(Clone)]
pub(super) struct Feedback {
    pub(super) storage: Storage,
    pub(super) cases: Cases,
    mail: Mail,
    /// Held while messages are counted or changed, so that no request undoes another.
    writing: Arc<Mutex<()>>,
}

impl Feedback {
    pub(super) fn open(storage: Storage, mail: Mail) -> Self {
        Self {
            cases: Cases::open(storage.shared_file("cases")),
            storage,
            mail,
            writing: Arc::default(),
        }
    }

    pub(super) fn writing(&self) -> MutexGuard<'_, ()> {
        self.writing.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

pub(super) fn routes(feedback: Feedback) -> Router {
    Router::new()
        .route(
            "/feedback",
            post(send).layer(DefaultBodyLimit::max(BODY_BYTES)),
        )
        .with_state(feedback)
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum App {
    Web,
    Desktop,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Sent {
    text: String,
    app: App,
    version: Option<String>,
}

#[derive(Clone, Deserialize, Serialize)]
pub(super) struct Record {
    pub(super) text: String,
    pub(super) app: App,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) version: Option<String>,
    /// A message from before the cases has none, and only such a message says whether it is done.
    case: Option<u32>,
    #[serde(default, skip_serializing)]
    done: bool,
    /// Stays true when the server stops before the email has left.
    #[serde(default, rename = "notEmailed", skip_serializing_if = "Not::not")]
    pub(super) not_emailed: bool,
}

pub(super) fn valid_version(version: Option<&str>) -> bool {
    version.is_none_or(|version| {
        version.chars().count() <= VERSION_CHARS && !version.contains(char::is_control)
    })
}

async fn send(
    State(feedback): State<Feedback>,
    Extension(user): Extension<User>,
    message: Result<Json<Sent>, JsonRejection>,
) -> Result<Json<()>, ApiError> {
    let Json(message) = message.map_err(|error| match error.status() {
        StatusCode::PAYLOAD_TOO_LARGE => TOO_LONG,
        status => ApiError(status, "Invalid feedback."),
    })?;
    let text = message.text.trim();
    if text.is_empty() {
        return Err(ApiError(StatusCode::BAD_REQUEST, "Enter your feedback."));
    }
    if text.chars().count() > TEXT_CHARS {
        return Err(TOO_LONG);
    }
    if !valid_version(message.version.as_deref()) {
        return Err(ApiError(StatusCode::BAD_REQUEST, "Invalid version."));
    }
    let mut record = Record {
        text: text.to_owned(),
        app: message.app,
        version: message.version,
        case: None,
        done: false,
        not_emailed: feedback.mail.is_on(),
    };
    spawn_blocking(move || {
        let folder = feedback.storage.folder(&user.id).join(FEEDBACK);
        let writing = feedback.writing();
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| NOT_SAVED)?
            .as_secs();
        let sent = ids(&folder).map_err(|_| NOT_SAVED)?;
        let recent = sent
            .iter()
            .filter(|(time, _)| time.saturating_add(DAY) > now)
            .count();
        if recent >= MESSAGES_A_DAY {
            return Err(ApiError(
                StatusCode::TOO_MANY_REQUESTS,
                "You sent 20 messages within 24 hours. Try again later.",
            ));
        }
        let mut random = [0; 4];
        getrandom::fill(&mut random).map_err(|_| NOT_SAVED)?;
        let id = format!("{now}-{}", hex::encode(random));
        let case = feedback.cases.create(Status::New).map_err(|_| NOT_SAVED)?;
        record.case = Some(case);
        write(&folder, &id, &record).map_err(|_| NOT_SAVED)?;
        drop(writing);
        if record.not_emailed && email(&feedback, &user.id, case, &record) {
            let _writing = feedback.writing();
            // An administrator can have moved the message meanwhile. It stays there, and if this
            // fails, the message only claims that its email is missing.
            if let Ok(Some(mut record)) = read(&folder, &id) {
                record.not_emailed = false;
                write(&folder, &id, &record).unwrap_or_default();
            }
        }
        Ok(())
    })
    .await
    .map_err(|_| NOT_SAVED)??;
    Ok(Json(()))
}

fn email(feedback: &Feedback, sender: &str, case: u32, record: &Record) -> bool {
    let Some(Person { id, name, email }) = feedback.storage.person(sender) else {
        return false;
    };
    let app = match record.app {
        App::Web => "Web",
        App::Desktop => "Desktop",
    };
    let version = record.version.as_deref().unwrap_or_default();
    let contact = email.as_ref().unwrap_or(&id);
    // A subject is one line of a limited length, whatever the account is called.
    let shown: String = name
        .chars()
        .filter(|character| !character.is_control())
        .take(100)
        .collect();
    feedback.mail.send(&Email {
        subject: &format!("Case {case}: feedback from {shown}"),
        text: format!("{}\n\n{name}, {contact}\n{app} {version}", record.text).trim_end(),
        reply_to: email.as_deref(),
    })
}

impl Feedback {
    /// All messages, the oldest first, and whether one is damaged. Call it while `writing` is
    /// held, because a message from before the cases gets its case here.
    pub(super) fn messages(&self) -> io::Result<(Vec<Message>, bool)> {
        let mut damaged = false;
        let mut found = Vec::new();
        for account in self.storage.people() {
            let folder = self.storage.folder(&account.id).join(FEEDBACK);
            for (time, id) in ids(&folder)? {
                match read(&folder, &id)? {
                    Some(record) => found.push((time, id, folder.clone(), account.clone(), record)),
                    None => damaged = true,
                }
            }
        }
        found.sort_by(|(a, first, ..), (b, second, ..)| a.cmp(b).then_with(|| first.cmp(second)));
        let mut messages = Vec::new();
        for (time, id, folder, account, record) in found {
            let case = if let Some(case) = record.case {
                case
            } else {
                self.cases.create(if record.done {
                    Status::Done
                } else {
                    Status::New
                })?
            };
            let message = Message {
                id,
                time,
                account,
                case,
                record,
                folder,
            };
            if message.record.case.is_none() {
                message.store_in(case)?;
            }
            messages.push(message);
        }
        Ok((messages, damaged))
    }
}

pub(super) struct Message {
    pub(super) id: String,
    /// Seconds since 1970.
    pub(super) time: u64,
    pub(super) account: Person,
    pub(super) case: u32,
    pub(super) record: Record,
    folder: PathBuf,
}

impl Message {
    pub(super) fn store_in(&self, case: u32) -> io::Result<()> {
        let record = Record {
            case: Some(case),
            ..self.record.clone()
        };
        write(&self.folder, &self.id, &record)
    }
}

/// An ID is the time in seconds and eight random hexadecimal digits, so it is a safe file name.
fn time_of(id: &str) -> Option<u64> {
    let (time, random) = id.split_once('-')?;
    let valid = time.bytes().all(|byte| byte.is_ascii_digit())
        && random.len() == 8
        && random
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'));
    valid.then(|| time.parse().ok()).flatten()
}

fn ids(folder: &Path) -> io::Result<Vec<(u64, String)>> {
    let entries = match fs::read_dir(folder) {
        Ok(entries) => entries,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error),
    };
    let mut ids = Vec::new();
    for entry in entries {
        let name = entry?.file_name();
        if let Some(id) = name.to_str().and_then(|name| name.strip_suffix(".json"))
            && let Some(time) = time_of(id)
        {
            ids.push((time, id.to_owned()));
        }
    }
    Ok(ids)
}

/// Returns nothing for a file that holds no message.
fn read(folder: &Path, id: &str) -> io::Result<Option<Record>> {
    let bytes = fs::read(folder.join(format!("{id}.json")))?;
    Ok(serde_json::from_slice(&bytes).ok())
}

pub(super) fn write(folder: &Path, id: &str, content: &impl Serialize) -> io::Result<()> {
    fs::create_dir_all(folder)?;
    let mut staged = NamedTempFile::new_in(folder)?;
    serde_json::to_writer(&mut staged, content)?;
    staged.as_file().sync_all()?;
    staged.persist(folder.join(format!("{id}.json")))?;
    Ok(())
}
