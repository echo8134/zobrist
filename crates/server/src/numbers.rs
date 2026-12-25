//! What a program may watch without learning who anybody is, such as an AI agent. Strangers write
//! names and feedback, so without them it reads no orders from a stranger either.

use std::collections::HashMap;
use std::io;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use axum::extract::State;
use axum::http::StatusCode;
use axum::routing::get;
use axum::{Extension, Json, Router};
use serde::Serialize;
use serde_json::{Map, Value};
use tokio::task::spawn_blocking;

use crate::errors::{Errors, Summary};
use crate::feedback::Feedback;
use crate::log::Event;
use crate::status::Status;
use crate::storage::Storage;
use crate::{ApiError, User, cases, storage};

/// A program that asks every minute must not push everything else out of the log.
const PAUSE: Duration = Duration::from_hours(1);

const REFUSED: ApiError = ApiError(
    StatusCode::FORBIDDEN,
    "Only for accounts that may read the numbers.",
);
const FAILED: ApiError = ApiError(
    StatusCode::INTERNAL_SERVER_ERROR,
    "Cannot read the numbers.",
);

#[derive(Serialize)]
struct Numbers {
    accounts: storage::Counts,
    cases: cases::Counts,
    server: Status,
    errors: Vec<Summary>,
    /// The newest first.
    log: Vec<Map<String, Value>>,
    /// Whether older entries exist that this answer leaves out.
    more: bool,
}

#[derive(Clone)]
pub(super) struct Sources {
    pub(super) storage: Storage,
    pub(super) feedback: Feedback,
    pub(super) errors: Errors,
    /// Seconds since 1970.
    pub(super) started: u64,
}

pub(super) fn routes(sources: Sources) -> Router {
    let noted: Arc<Mutex<HashMap<String, Instant>>> = Arc::default();
    Router::new()
        .route(
            "/numbers",
            get(
                move |State(sources): State<Sources>, Extension(user): Extension<User>| async move {
                    if !sources.storage.is_reader(&user.id) {
                        return Err(REFUSED);
                    }
                    spawn_blocking(move || {
                        let mut noted = noted.lock().unwrap_or_else(PoisonError::into_inner);
                        if noted.get(&user.id).is_none_or(|at| at.elapsed() >= PAUSE) {
                            sources.storage.log().add(&user.id, Event::NumbersRead)?;
                            noted.insert(user.id, Instant::now());
                        }
                        drop(noted);
                        sources.read().map(Json)
                    })
                    .await
                    .map_err(|_| FAILED)?
                    .map_err(|_| FAILED)
                },
            ),
        )
        .with_state(sources)
}

impl Sources {
    fn read(&self) -> io::Result<Numbers> {
        let (log, more) = self.storage.log().without_names()?;
        Ok(Numbers {
            accounts: self.storage.counts(),
            cases: self.feedback.counts()?,
            server: Status::read(self.started, &self.storage),
            errors: self.errors.summaries(),
            log,
            more,
        })
    }
}
