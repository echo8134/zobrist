//! What failed, how often and since when, for the administrators. Only kinds are counted, so the
//! numbers say nothing about who met an error or with which game.

use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::mem;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::thread;
use std::time::Duration;

use axum::extract::Request;
use axum::http::Method;
use axum::middleware::{self, Next};
use axum::routing::get;
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use tempfile::NamedTempFile;
use tokio::task::spawn_blocking;
use tokio::time::sleep;

use crate::administration::authorize;
use crate::sessions::now;
use crate::storage::Storage;

const HOUR: u64 = 60 * 60;
const DAY: u64 = 24 * HOUR;
const KEPT_DAYS: u64 = 90;
const WEEK: u64 = 7;
/// An error that repeats must not keep the disk busy.
const PAUSE: Duration = Duration::from_mins(1);

#[derive(Clone, Copy, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "camelCase")]
enum Kind {
    AnalysisRead,
    AnalysisSave,
    ReferenceRead,
    Request,
    /// An error that the web page met and reported.
    Browser,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
struct Tally {
    count: u64,
    /// The start of the hour in seconds since 1970, as for `last`.
    first: u64,
    last: u64,
}

type Days = BTreeMap<u64, BTreeMap<Kind, Tally>>;

#[derive(Clone)]
pub(super) struct Errors(Arc<Shared>);

struct Shared {
    file: PathBuf,
    counted: Mutex<Counted>,
}

struct Counted {
    days: Days,
    /// A write follows after the pause and brings along what is counted until then.
    planned: bool,
}

impl Errors {
    /// Counts from a damaged file are gone. They must not stop the server.
    pub(super) fn open(file: PathBuf) -> Self {
        let days = fs::read(&file)
            .ok()
            .and_then(|days| serde_json::from_slice(&days).ok())
            .unwrap_or_default();
        let errors = Self(Arc::new(Shared {
            file,
            counted: Mutex::new(Counted {
                days,
                planned: false,
            }),
        }));
        errors.expire();
        let expiring = errors.clone();
        thread::spawn(move || {
            loop {
                thread::sleep(Duration::from_hours(1));
                expiring.expire();
            }
        });
        errors
    }

    /// What stays in the file after an error goes with the next write.
    fn expire(&self) {
        let today = now().as_secs() / DAY;
        let mut counted = self.counted();
        let before = counted.days.len();
        counted.days.retain(|day, _| day + KEPT_DAYS > today);
        if counted.days.len() < before {
            drop(self.write(&counted.days));
        }
    }

    fn counted(&self) -> MutexGuard<'_, Counted> {
        self.0
            .counted
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    /// Writes the first error of a kind on a day at once. The answer is whether the caller has to
    /// write the counts after a pause.
    fn add(&self, kind: Kind) -> bool {
        // An hour is exact enough to find the reason.
        let now = now().as_secs() / HOUR * HOUR;
        let mut counted = self.counted();
        let tally = counted
            .days
            .entry(now / DAY)
            .or_default()
            .entry(kind)
            .or_insert(Tally {
                count: 0,
                first: now,
                last: now,
            });
        tally.count += 1;
        tally.last = now;
        let written = tally.count == 1 && self.write(&counted.days).is_ok();
        !written && !mem::replace(&mut counted.planned, true)
    }

    fn write_planned(&self) -> io::Result<()> {
        let mut counted = self.counted();
        counted.planned = false;
        self.write(&counted.days)
    }

    fn write(&self, days: &Days) -> io::Result<()> {
        let folder = self.0.file.parent().ok_or(io::ErrorKind::NotFound)?;
        fs::create_dir_all(folder)?;
        let mut staged = NamedTempFile::new_in(folder)?;
        serde_json::to_writer(&mut staged, days)?;
        staged.persist(&self.0.file)?;
        Ok(())
    }

    fn summaries(&self) -> Vec<Summary> {
        let today = now().as_secs() / DAY;
        let mut summaries: BTreeMap<Kind, Summary> = BTreeMap::new();
        for (day, kinds) in &self.counted().days {
            if day + KEPT_DAYS <= today {
                continue;
            }
            for (&kind, tally) in kinds {
                let summary = summaries.entry(kind).or_insert(Summary {
                    kind,
                    week: 0,
                    count: 0,
                    first: tally.first,
                    last: tally.last,
                });
                if day + WEEK > today {
                    summary.week += tally.count;
                }
                summary.count += tally.count;
                summary.last = tally.last;
            }
        }
        summaries.into_values().collect()
    }

    /// Counts what fails below, and each error that the web page reports.
    pub(super) fn watch(&self, api: Router) -> Router {
        let errors = self.clone();
        api.layer(middleware::from_fn(move |request: Request, next: Next| {
            let errors = errors.clone();
            async move {
                let (failure, report) = {
                    let path = request.uri().path().split('/').nth(1);
                    let read = matches!(*request.method(), Method::GET | Method::HEAD);
                    let failure = match path {
                        Some("analyses") if read => Kind::AnalysisRead,
                        Some("analyses") => Kind::AnalysisSave,
                        Some("collections") => Kind::ReferenceRead,
                        _ => Kind::Request,
                    };
                    (
                        failure,
                        path == Some("errors") && request.method() == Method::POST,
                    )
                };
                let response = next.run(request).await;
                let status = response.status();
                let kind = if status.is_server_error() {
                    Some(failure)
                } else if report && status.is_success() {
                    Some(Kind::Browser)
                } else {
                    None
                };
                if let Some(kind) = kind {
                    // The disk can be the reason for the error. The count in memory stays.
                    let counting = errors.clone();
                    if let Ok(true) = spawn_blocking(move || counting.add(kind)).await {
                        tokio::spawn(async move {
                            sleep(PAUSE).await;
                            drop(spawn_blocking(move || errors.write_planned()).await);
                        });
                    }
                }
                response
            }
        }))
    }
}

#[derive(Clone, Copy, Serialize)]
struct Summary {
    kind: Kind,
    /// How often within the last seven days.
    week: u64,
    /// How often within the last 90 days.
    count: u64,
    first: u64,
    last: u64,
}

#[derive(Serialize)]
struct Page {
    /// Whether the server reports errors to Sentry too.
    sentry: bool,
    errors: Vec<Summary>,
}

pub(super) fn routes(storage: Storage, errors: Errors, sentry: bool) -> Router {
    Router::new()
        .route(
            "/admin/errors",
            get(move || async move {
                Json(Page {
                    sentry,
                    errors: errors.summaries(),
                })
            }),
        )
        .route_layer(middleware::from_fn_with_state(storage, authorize))
}
