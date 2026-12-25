//! What players tell the people who run the server. Each message is one file in the folder of its
//! account, so it is backed up and removed together with everything else the account stores.
//!
//! A message without a name lies in a folder of its own and nothing says who sent it. A time beside
//! the sign-ins could, and so could a case number or an email at that moment. So it keeps only its
//! day and gets its case on the next one.

use std::collections::HashMap;
use std::fs::{self, FileTimes, OpenOptions};
use std::io::{self, ErrorKind};
use std::ops::Not;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, RwLockReadGuard};
use std::thread;
use std::time::{Duration, UNIX_EPOCH};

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
use crate::workos::now;
use crate::{ApiError, User};

pub(super) const TEXT_CHARS: usize = 10_000;
const VERSION_CHARS: usize = 40;
// JSON may write one character as two escapes of six bytes.
pub(super) const BODY_BYTES: usize = TEXT_CHARS * 12 + 1024;
pub(super) const DAY: u64 = 24 * 60 * 60;
/// Feedback does not count towards the storage limit, so its number is limited instead.
const MESSAGES_A_DAY: usize = 20;
const UNNAMED_A_DAY: usize = 5;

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
    writing: Arc<Mutex<()>>,
    unnamed: Arc<Mutex<Unnamed>>,
}

/// How many messages without a name each account sent on this day. Only in memory, and it never
/// says which ones.
#[derive(Default)]
struct Unnamed {
    day: u64,
    sent: HashMap<String, usize>,
}

impl Feedback {
    pub(super) fn open(storage: Storage, mail: Mail) -> Self {
        let feedback = Self {
            cases: Cases::open(storage.shared_file("cases")),
            storage,
            mail,
            writing: Arc::default(),
            unnamed: Arc::default(),
        };
        // What stays behind after an error waits for the next hour.
        feedback.expire().unwrap_or_default();
        let hourly = feedback.clone();
        thread::spawn(move || {
            loop {
                hourly.deliver().unwrap_or_default();
                thread::sleep(Duration::from_hours(1));
                hourly.expire().unwrap_or_default();
            }
        });
        feedback
    }

    fn unnamed_folder(&self) -> PathBuf {
        self.storage.shared_file("anonymous")
    }

    /// Gives the messages without a name from earlier days their cases, in the order of their
    /// random IDs, and sends their emails.
    fn deliver(&self) -> io::Result<()> {
        let folder = self.unnamed_folder();
        let today = now() / DAY;
        let mut delivered = Vec::new();
        {
            let _writing = self.writing();
            for id in unnamed_ids(&folder)? {
                let Some(mut record) = read(&folder, &id)? else {
                    continue;
                };
                if record.case.is_none() && record.day == Some(today) {
                    // The server may have stopped while it saved this one.
                    keep_only_the_day(&folder, &id, today)?;
                }
                if record.case.is_none() && record.day.is_some_and(|day| day < today) {
                    let case = self.cases.create(Status::New)?;
                    record.case = Some(case);
                    write(&folder, &id, &record)?;
                    delivered.push((id, case, record));
                }
            }
        }
        for (id, case, record) in delivered {
            self.send_email(&folder, &id, None, case, &record);
        }
        Ok(())
    }

    fn send_email(
        &self,
        folder: &Path,
        id: &str,
        sender: Option<&str>,
        case: u32,
        record: &Record,
    ) {
        if record.not_emailed && email(self, sender, case, record) {
            let _writing = self.writing();
            // An administrator can have moved the message meanwhile. It stays there, and if this
            // fails, the message only claims that its email is missing.
            if let Ok(Some(mut record)) = read(folder, id) {
                record.not_emailed = false;
                write(folder, id, &record).unwrap_or_default();
            }
        }
    }

    /// Held while messages are counted or changed, so that no request undoes another and no
    /// account is deleted meanwhile.
    pub(super) fn writing(&self) -> (RwLockReadGuard<'_, ()>, MutexGuard<'_, ()>) {
        (
            self.storage.saving(),
            self.writing.lock().unwrap_or_else(PoisonError::into_inner),
        )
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
    #[serde(default)]
    anonymous: bool,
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
    #[serde(skip_serializing_if = "Option::is_none")]
    case: Option<u32>,
    #[serde(default, skip_serializing)]
    done: bool,
    /// Days since 1970, only in a message without a name. The ID of the others holds their time.
    #[serde(skip_serializing_if = "Option::is_none")]
    day: Option<u64>,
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
    let record = Record {
        text: text.to_owned(),
        app: message.app,
        version: message.version,
        case: None,
        done: false,
        day: None,
        not_emailed: feedback.mail.is_on(),
    };
    let store = if message.anonymous {
        store_unnamed
    } else {
        store_named
    };
    spawn_blocking(move || store(&feedback, &user.id, record))
        .await
        .map_err(|_| NOT_SAVED)??;
    Ok(Json(()))
}

fn store_named(feedback: &Feedback, sender: &str, mut record: Record) -> Result<(), ApiError> {
    let folder = feedback.storage.folder(sender).join(FEEDBACK);
    let writing = feedback.writing();
    // The account can be deleted while the message is still on its way.
    feedback.storage.person(sender).ok_or(NOT_SAVED)?;
    let now = now();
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
    let id = format!("{now}-{}", random::<4>()?);
    let case = feedback.cases.create(Status::New).map_err(|_| NOT_SAVED)?;
    record.case = Some(case);
    write(&folder, &id, &record).map_err(|_| NOT_SAVED)?;
    drop(writing);
    feedback.send_email(&folder, &id, Some(sender), case, &record);
    Ok(())
}

fn store_unnamed(feedback: &Feedback, sender: &str, mut record: Record) -> Result<(), ApiError> {
    let today = now() / DAY;
    let mut unnamed = feedback
        .unnamed
        .lock()
        .unwrap_or_else(PoisonError::into_inner);
    if unnamed.day != today {
        *unnamed = Unnamed {
            day: today,
            sent: HashMap::new(),
        };
    }
    let sent = unnamed.sent.entry(sender.to_owned()).or_default();
    if *sent >= UNNAMED_A_DAY {
        return Err(ApiError(
            StatusCode::TOO_MANY_REQUESTS,
            "You sent 5 messages without your name today. Try again tomorrow.",
        ));
    }
    record.day = Some(today);
    let folder = feedback.unnamed_folder();
    let id = random::<8>()?;
    write(&folder, &id, &record)
        .and_then(|()| keep_only_the_day(&folder, &id, today))
        .map_err(|_| {
            fs::remove_file(folder.join(format!("{id}.json"))).unwrap_or_default();
            NOT_SAVED
        })?;
    *sent += 1;
    Ok(())
}

/// The message says only its day, so its file must not say more.
fn keep_only_the_day(folder: &Path, id: &str, day: u64) -> io::Result<()> {
    let start = UNIX_EPOCH + Duration::from_secs(day * DAY);
    let times = FileTimes::new().set_accessed(start).set_modified(start);
    OpenOptions::new()
        .write(true)
        .open(folder.join(format!("{id}.json")))?
        .set_times(times)?;
    #[cfg(unix)]
    fs::File::open(folder)?.set_times(times)?;
    Ok(())
}

fn random<const BYTES: usize>() -> Result<String, ApiError> {
    let mut random = [0; BYTES];
    getrandom::fill(&mut random).map_err(|_| NOT_SAVED)?;
    Ok(hex::encode(random))
}

fn email(feedback: &Feedback, sender: Option<&str>, case: u32, record: &Record) -> bool {
    let app = match record.app {
        App::Web => "Web",
        App::Desktop => "Desktop",
    };
    let version = record.version.as_deref().unwrap_or_default();
    let Some(sender) = sender else {
        return feedback.mail.send(&Email {
            subject: &format!("Case {case}: feedback without a name"),
            text: format!("{}\n\nNobody can answer it.\n{app} {version}", record.text).trim_end(),
            reply_to: None,
        });
    };
    let Some(Person { id, name, email }) = feedback.storage.person(sender) else {
        return false;
    };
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
                    Some(record) => {
                        found.push((time, id, folder.clone(), Some(account.clone()), record));
                    }
                    None => damaged = true,
                }
            }
        }
        let folder = self.unnamed_folder();
        for id in unnamed_ids(&folder)? {
            match read(&folder, &id)? {
                // Before its next day it is nobody's to see.
                Some(record) if record.case.is_none() => (),
                Some(record) => {
                    let time = record.day.unwrap_or_default() * DAY;
                    found.push((time, id, folder.clone(), None, record));
                }
                None => damaged = true,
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
    pub(super) account: Option<Person>,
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

    pub(super) fn delete(&self) -> io::Result<()> {
        fs::remove_file(self.folder.join(format!("{}.json", self.id)))
    }
}

/// The ID of a message with a name is the time in seconds and eight random hexadecimal digits, so
/// it is a safe file name.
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
    let names = names(folder)?.into_iter();
    Ok(names.filter_map(|id| Some((time_of(&id)?, id))).collect())
}

/// The names of the JSON files in a folder, without their extension.
fn names(folder: &Path) -> io::Result<Vec<String>> {
    let files = match fs::read_dir(folder) {
        Ok(files) => files,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error),
    };
    let mut names = Vec::new();
    for file in files {
        let name = file?.file_name();
        names.extend(
            name.to_str()
                .and_then(|name| name.strip_suffix(".json"))
                .map(str::to_owned),
        );
    }
    Ok(names)
}

/// The ID of a message without a name is random only, so it says nothing about the time.
fn unnamed_ids(folder: &Path) -> io::Result<Vec<String>> {
    let mut ids: Vec<_> = names(folder)?
        .into_iter()
        .filter(|name| name.len() == 16 && name.bytes().all(|byte| byte.is_ascii_hexdigit()))
        .collect();
    ids.sort();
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
