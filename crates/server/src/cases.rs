//! What administrators make of the feedback. A message names its case, and the case adds a status
//! and notes. So a text goes together with its account, and no case points to a message that is gone.

use std::cmp::Reverse;
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::{self, ErrorKind};
use std::ops::Not;
use std::path::PathBuf;

use axum::extract::rejection::{JsonRejection, PathRejection};
use axum::extract::{DefaultBodyLimit, Path, State};
use axum::http::StatusCode;
use axum::middleware;
use axum::routing::{get, put};
use axum::{Extension, Json, Router};
use serde::{Deserialize, Serialize};
use tokio::task::spawn_blocking;

use crate::administration::authorize;
use crate::feedback::{App, BODY_BYTES, DAY, Feedback, Message, TEXT_CHARS, write};
use crate::log::Event;
use crate::storage::Person;
use crate::workos::now;
use crate::{ApiError, User};

/// The days after which a case goes, counted from the arrival of its newest message. The guide of
/// the server and the page Feedback name them too.
const KEPT_DAYS: u64 = 365;
const NOT_FOUND: ApiError = ApiError(StatusCode::NOT_FOUND, "Case not found.");
const NO_MESSAGE: ApiError = ApiError(StatusCode::NOT_FOUND, "Feedback not found.");
const TOO_LONG: ApiError = ApiError(
    StatusCode::PAYLOAD_TOO_LARGE,
    "The notes of a case hold at most 10,000 characters. Shorten them.",
);
const FAILED: ApiError = ApiError(
    StatusCode::INTERNAL_SERVER_ERROR,
    "Cannot access the feedback.",
);
const CHECK_NOTES: &str =
    "\n\nA player of this case deleted their account. Remove what the notes say about them.";

#[derive(Clone, Copy, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Status {
    #[default]
    New,
    InProgress,
    WaitingForPlayer,
    Done,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Case {
    state: Status,
    notes: String,
}

/// One file for each number that was ever given. The file stays when its case has no message
/// left, so an old number never means something new.
#[derive(Clone)]
pub(super) struct Cases(PathBuf);

impl Cases {
    pub(super) fn open(folder: PathBuf) -> Self {
        Self(folder)
    }

    pub(super) fn create(&self, state: Status) -> io::Result<u32> {
        let number = self.numbers()?.into_iter().max().unwrap_or_default() + 1;
        let notes = String::new();
        self.write(number, &Case { state, notes })?;
        Ok(number)
    }

    fn numbers(&self) -> io::Result<Vec<u32>> {
        let files = match fs::read_dir(&self.0) {
            Ok(files) => files,
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
            Err(error) => return Err(error),
        };
        let mut numbers = Vec::new();
        for file in files {
            let name = file?.file_name();
            numbers.extend(
                name.to_str()
                    .and_then(|name| name.strip_suffix(".json")?.parse::<u32>().ok()),
            );
        }
        Ok(numbers)
    }

    /// Returns nothing for a case whose file is damaged or missing.
    fn read(&self, number: u32) -> io::Result<Option<Case>> {
        match fs::read(self.0.join(format!("{number}.json"))) {
            Ok(case) => Ok(serde_json::from_slice(&case).ok()),
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error),
        }
    }

    /// Forgets the notes of a case without messages. Its number stays taken.
    fn clear(&self, number: u32) -> io::Result<()> {
        if self.read(number)?.is_some_and(|case| case.notes.is_empty()) {
            return Ok(());
        }
        let state = Status::Done;
        let notes = String::new();
        self.write(number, &Case { state, notes })
    }

    fn write(&self, number: u32, case: &Case) -> io::Result<()> {
        write(&self.0, &number.to_string(), case)
    }
}

#[derive(Serialize)]
struct Page {
    /// The case with the newest message first.
    cases: Vec<Entry>,
    #[serde(skip_serializing_if = "Option::is_none")]
    warning: Option<&'static str>,
}

#[derive(Serialize)]
struct Entry {
    number: u32,
    #[serde(flatten)]
    case: Case,
    /// The oldest first.
    messages: Vec<Said>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Said {
    id: String,
    /// Missing in a message without a name.
    #[serde(skip_serializing_if = "Option::is_none")]
    account: Option<Person>,
    /// Seconds since 1970. Without a name it is the start of the day.
    time: u64,
    app: App,
    #[serde(skip_serializing_if = "Option::is_none")]
    version: Option<String>,
    text: String,
    #[serde(skip_serializing_if = "Not::not")]
    not_emailed: bool,
}

impl Feedback {
    /// Also removes the notes of each case that has no message left, because nothing shows them.
    /// A damaged message does not say which case it belongs to, so then all notes stay.
    fn page(&self) -> io::Result<Page> {
        let _writing = self.writing();
        let (messages, mut damaged) = self.messages()?;
        let mut said: BTreeMap<u32, Vec<Said>> = BTreeMap::new();
        for Message {
            id,
            time,
            account,
            case,
            record,
            ..
        } in messages
        {
            said.entry(case).or_default().push(Said {
                id,
                account,
                time,
                app: record.app,
                version: record.version,
                text: record.text,
                not_emailed: record.not_emailed,
            });
        }
        for number in self.cases.numbers()? {
            if !damaged && !said.contains_key(&number) {
                self.cases.clear(number)?;
            }
        }
        let mut cases = Vec::new();
        for (number, messages) in said {
            let case = self.cases.read(number)?;
            damaged |= case.is_none();
            cases.push(Entry {
                number,
                case: case.unwrap_or_default(),
                messages,
            });
        }
        let newest = |entry: &Entry| entry.messages.iter().map(|message| message.time).max();
        cases.sort_by_key(|entry| Reverse((newest(entry), entry.number)));
        Ok(Page {
            cases,
            warning: damaged
                .then_some("Some feedback or notes are hidden because their file is damaged."),
        })
    }

    /// Asks to check the notes of each case that an account shares with others. Call it before the
    /// account goes, because afterwards nobody knows its cases.
    pub(super) fn ask_to_check_notes(&self, account: &str) -> io::Result<()> {
        let _writing = self.writing();
        let (messages, _) = self.messages()?;
        let from_account = |message: &&Message| {
            let sender = message.account.as_ref();
            sender.is_some_and(|sender| sender.id == account)
        };
        let (own, others): (Vec<_>, Vec<_>) = messages.iter().partition(from_account);
        let own: BTreeSet<u32> = own.iter().map(|message| message.case).collect();
        for number in others.iter().map(|message| message.case) {
            if own.contains(&number)
                && let Some(mut case) = self.cases.read(number)?
                && !case.notes.is_empty()
                && !case.notes.ends_with(CHECK_NOTES)
            {
                case.notes.push_str(CHECK_NOTES);
                self.cases.write(number, &case)?;
            }
        }
        Ok(())
    }

    pub(super) fn forget_deleted_accounts(&self) -> io::Result<()> {
        self.page().map(drop)
    }

    /// Deletes each case whose newest message is too old. The notes go first, because without a
    /// message nothing leads to them any more.
    pub(super) fn expire(&self) -> io::Result<()> {
        let _writing = self.writing();
        let (messages, _) = self.messages()?;
        let oldest = now().saturating_sub(KEPT_DAYS * DAY);
        let kept: BTreeSet<u32> = messages
            .iter()
            .filter(|message| message.time >= oldest)
            .map(|message| message.case)
            .collect();
        for message in messages {
            if !kept.contains(&message.case) {
                self.cases.clear(message.case)?;
                message.delete()?;
            }
        }
        Ok(())
    }

    fn change(&self, number: u32, case: &Case) -> Result<(), ApiError> {
        if case.notes.chars().count() > TEXT_CHARS {
            return Err(TOO_LONG);
        }
        let _writing = self.writing();
        let (messages, _) = self.messages().map_err(|_| FAILED)?;
        if messages.iter().all(|message| message.case != number) {
            return Err(NOT_FOUND);
        }
        self.cases.write(number, case).map_err(|_| FAILED)
    }

    /// Moves a message into the case, or into a new one of its own.
    fn assign(&self, id: &str, number: Option<u32>) -> Result<(), ApiError> {
        let _writing = self.writing();
        let (messages, _) = self.messages().map_err(|_| FAILED)?;
        let Some(message) = messages.iter().find(|message| message.id == id) else {
            return Err(NO_MESSAGE);
        };
        let in_case = |number| {
            messages
                .iter()
                .filter(|message| message.case == number)
                .count()
        };
        let from = message.case;
        let alone = in_case(from) == 1;
        if number == Some(from) || (number.is_none() && alone) {
            return Ok(());
        }
        let read = |number| {
            let case = self.cases.read(number).map_err(|_| FAILED)?;
            Ok::<_, ApiError>(case.unwrap_or_default())
        };
        let left = read(from)?;
        let number = match number {
            Some(number) if in_case(number) == 0 => return Err(NOT_FOUND),
            Some(number) => number,
            None => self.cases.create(left.state).map_err(|_| FAILED)?,
        };
        // The last message takes the notes along. Its old case then has nothing that shows them.
        if alone && !left.notes.is_empty() {
            let mut case = read(number)?;
            let joined = format!("\n\n{}", left.notes);
            // They are there already if the server stopped before it moved the message.
            if case.notes.is_empty() {
                case.notes = left.notes;
            } else if case.notes != left.notes && !case.notes.ends_with(&joined) {
                case.notes.push_str(&joined);
            }
            if case.notes.chars().count() > TEXT_CHARS {
                return Err(TOO_LONG);
            }
            self.cases.write(number, &case).map_err(|_| FAILED)?;
        }
        message.store_in(number).map_err(|_| FAILED)
    }

    /// Deletes a message without a name. One with a name goes with its account.
    fn delete(&self, by: &str, number: u32, id: &str) -> Result<(), ApiError> {
        let _writing = self.writing();
        let (messages, _) = self.messages().map_err(|_| FAILED)?;
        let message = messages
            .iter()
            .find(|message| message.id == id && message.case == number && message.account.is_none())
            .ok_or(NO_MESSAGE)?;
        let event = Event::FeedbackDeleted { case: number };
        self.storage.log().add(by, event).map_err(|_| FAILED)?;
        message.delete().map_err(|_| FAILED)
    }
}

pub(super) fn routes(feedback: Feedback) -> Router {
    Router::new()
        .route("/admin/cases", get(list).post(separate))
        .route(
            "/admin/cases/{number}",
            put(change).layer(DefaultBodyLimit::max(BODY_BYTES)),
        )
        .route(
            "/admin/cases/{number}/messages/{id}",
            put(join).delete(delete),
        )
        .route_layer(middleware::from_fn_with_state(
            feedback.storage.clone(),
            authorize,
        ))
        .with_state(feedback)
}

async fn list(State(feedback): State<Feedback>) -> Result<Json<Page>, ApiError> {
    answer(feedback, |_| Ok(())).await
}

async fn change(
    State(feedback): State<Feedback>,
    number: Result<Path<u32>, PathRejection>,
    case: Result<Json<Case>, JsonRejection>,
) -> Result<Json<Page>, ApiError> {
    let Path(number) = number.map_err(|_| NOT_FOUND)?;
    let Json(case) = case.map_err(|error| match error.status() {
        StatusCode::PAYLOAD_TOO_LARGE => TOO_LONG,
        status => ApiError(status, "Invalid case."),
    })?;
    answer(feedback, move |feedback| feedback.change(number, &case)).await
}

async fn join(
    State(feedback): State<Feedback>,
    path: Result<Path<(u32, String)>, PathRejection>,
) -> Result<Json<Page>, ApiError> {
    let Path((number, id)) = path.map_err(|_| NOT_FOUND)?;
    answer(feedback, move |feedback| feedback.assign(&id, Some(number))).await
}

async fn delete(
    State(feedback): State<Feedback>,
    Extension(user): Extension<User>,
    path: Result<Path<(u32, String)>, PathRejection>,
) -> Result<Json<Page>, ApiError> {
    let Path((number, id)) = path.map_err(|_| NO_MESSAGE)?;
    answer(feedback, move |feedback| {
        feedback.delete(&user.id, number, &id)
    })
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Separated {
    message: String,
}

async fn separate(
    State(feedback): State<Feedback>,
    separated: Result<Json<Separated>, JsonRejection>,
) -> Result<Json<Page>, ApiError> {
    let Json(Separated { message }) =
        separated.map_err(|error| ApiError(error.status(), "Invalid message."))?;
    answer(feedback, move |feedback| feedback.assign(&message, None)).await
}

/// Every change answers with all cases, because it can touch two of them.
async fn answer(
    feedback: Feedback,
    change: impl FnOnce(&Feedback) -> Result<(), ApiError> + Send + 'static,
) -> Result<Json<Page>, ApiError> {
    spawn_blocking(move || {
        change(&feedback)?;
        feedback.page().map(Json).map_err(|_| FAILED)
    })
    .await
    .map_err(|_| FAILED)?
}
