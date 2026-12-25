//! Who did what and when, for the administrators. Each day is one file with a line per entry, so
//! an old day goes without a change to the others.

use std::collections::{BTreeMap, HashSet};
use std::fs::{self, OpenOptions};
use std::io::{self, ErrorKind, Write as _};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use axum::extract::State;
use axum::http::StatusCode;
use axum::middleware;
use axum::routing::get;
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use tokio::task::spawn_blocking;

use crate::ApiError;
use crate::administration::authorize;
use crate::storage::{Person, Storage};

const DAY: u64 = 24 * 60 * 60;
const KEPT_DAYS: u64 = 90;
const SHOWN: usize = 1_000;

const FAILED: ApiError = ApiError(StatusCode::INTERNAL_SERVER_ERROR, "Cannot read the log.");

#[derive(Deserialize, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(super) enum Event {
    SignedUp,
    SignedIn,
    Activated { account: String, storage_bytes: u64 },
    Blocked { account: String },
    StorageChanged { account: String, storage_bytes: u64 },
    EmailsOn { to: String },
    EmailsOff,
}

/// Names its accounts by ID only, so the log always shows their current name and address.
#[derive(Deserialize, Serialize)]
struct Entry {
    /// Seconds since 1970.
    time: u64,
    by: String,
    #[serde(flatten)]
    event: Event,
}

impl Entry {
    fn accounts(&self) -> impl Iterator<Item = &str> {
        let about = match &self.event {
            Event::Activated { account, .. }
            | Event::Blocked { account }
            | Event::StorageChanged { account, .. } => Some(account.as_str()),
            Event::SignedUp | Event::SignedIn | Event::EmailsOn { .. } | Event::EmailsOff => None,
        };
        about.into_iter().chain([self.by.as_str()])
    }
}

#[derive(Clone)]
pub(super) struct Log(Arc<Shared>);

struct Shared {
    folder: PathBuf,
    writing: Mutex<()>,
}

/// The newest entries first.
#[derive(Default)]
struct Newest {
    entries: Vec<Entry>,
    more: bool,
    damaged: bool,
}

impl Log {
    pub(super) fn open(folder: PathBuf) -> Self {
        Self(Arc::new(Shared {
            folder,
            writing: Mutex::default(),
        }))
    }

    /// Call this before the change itself. Then a stop in between can leave an entry without its
    /// change, but never a change without its entry.
    pub(super) fn add(&self, by: &str, event: Event) -> io::Result<()> {
        let time = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(io::Error::other)?
            .as_secs();
        let entry = serde_json::to_string(&Entry {
            time,
            by: by.to_owned(),
            event,
        })?;
        let today = time / DAY;
        let _writing = self
            .0
            .writing
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        let days = self.days()?;
        for (_, old) in days.range(..today.saturating_sub(KEPT_DAYS)) {
            fs::remove_file(old)?;
        }
        fs::create_dir_all(&self.0.folder)?;
        let mut file = OpenOptions::new()
            .append(true)
            .create(true)
            .open(self.0.folder.join(format!("{today}.jsonl")))?;
        // The line break comes first, so an entry that was cut off cannot damage the next one.
        file.write_all(format!("\n{entry}").as_bytes())?;
        file.sync_data()
    }

    fn days(&self) -> io::Result<BTreeMap<u64, PathBuf>> {
        let files = match fs::read_dir(&self.0.folder) {
            Ok(files) => files,
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(BTreeMap::new()),
            Err(error) => return Err(error),
        };
        let mut days = BTreeMap::new();
        for file in files {
            let path = file?.path();
            if path
                .extension()
                .is_some_and(|extension| extension == "jsonl")
                && let Some(day) = path.file_stem().and_then(|day| day.to_str()?.parse().ok())
            {
                days.insert(day, path);
            }
        }
        Ok(days)
    }

    fn newest(&self) -> io::Result<Newest> {
        let mut newest = Newest::default();
        for path in self.days()?.values().rev() {
            for line in fs::read_to_string(path)?.lines().rev() {
                if line.is_empty() {
                    continue;
                }
                let Ok(entry) = serde_json::from_str(line) else {
                    newest.damaged = true;
                    continue;
                };
                if newest.entries.len() == SHOWN {
                    newest.more = true;
                    return Ok(newest);
                }
                newest.entries.push(entry);
            }
        }
        Ok(newest)
    }
}

#[derive(Serialize)]
struct Page {
    entries: Vec<Entry>,
    /// The accounts that the entries name.
    people: Vec<Person>,
    /// Whether older entries exist that this page leaves out.
    more: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    warning: Option<&'static str>,
}

pub(super) fn routes(storage: Storage) -> Router {
    Router::new()
        .route("/admin/log", get(list))
        .route_layer(middleware::from_fn_with_state(storage.clone(), authorize))
        .with_state(storage)
}

async fn list(State(storage): State<Storage>) -> Result<Json<Page>, ApiError> {
    spawn_blocking(move || {
        let Newest {
            entries,
            more,
            damaged,
        } = storage.log().newest()?;
        let named: HashSet<&str> = entries.iter().flat_map(Entry::accounts).collect();
        let people = storage
            .people()
            .into_iter()
            .filter(|person| named.contains(person.id.as_str()))
            .collect();
        Ok(Json(Page {
            entries,
            people,
            more,
            warning: damaged.then_some("Some entries are hidden because they are damaged."),
        }))
    })
    .await
    .map_err(|_| FAILED)?
    .map_err(|_: io::Error| FAILED)
}
