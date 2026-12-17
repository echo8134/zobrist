//! Each save publishes one immutable version under the authenticated account.

use std::fs;
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};

use axum::extract::rejection::{JsonRejection, PathRejection};
use axum::extract::{DefaultBodyLimit, Path as RoutePath, State};
use axum::http::StatusCode;
use axum::routing::get;
use axum::{Extension, Json, Router};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tempfile::NamedTempFile;
use tokio::task::spawn_blocking;
use zobrist_core::pgn;

use crate::{ApiError, User};

const NOT_FOUND: ApiError = ApiError(StatusCode::NOT_FOUND, "Analysis not found.");
const CONFLICT: ApiError = ApiError(
    StatusCode::CONFLICT,
    "A newer version is available. Keep your draft and compare the latest version.",
);
const STORAGE: ApiError = ApiError(
    StatusCode::INTERNAL_SERVER_ERROR,
    "Cannot access the analysis history.",
);

// Reserve space for the JSON keys and a full u64 version on every restore.
const ANALYSIS_BYTES: usize = 2 * 1024 * 1024;

pub(super) fn routes(root: PathBuf) -> Router {
    Router::new()
        .route("/analyses", get(list).post(create))
        .route("/analyses/{id}", get(latest).put(update))
        .route("/analyses/{id}/versions/{version}", get(previous))
        .layer(DefaultBodyLimit::max(ANALYSIS_BYTES + 64))
        .with_state(root)
}

#[derive(Deserialize, Serialize)]
struct Analysis {
    id: String,
    title: String,
    version: u64,
    pgn: String,
}

#[derive(Serialize)]
struct Summary {
    id: String,
    title: String,
    version: u64,
}

#[derive(Serialize)]
struct Library {
    items: Vec<Summary>,
    #[serde(skip_serializing_if = "Option::is_none")]
    warning: Option<&'static str>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Draft {
    title: String,
    pgn: String,
    version: Option<u64>,
}

type Body = Result<Json<Draft>, JsonRejection>;

async fn with_library<T: Send + 'static>(
    root: PathBuf,
    user: User,
    work: impl FnOnce(&Path) -> Result<T, ApiError> + Send + 'static,
) -> Result<Json<T>, ApiError> {
    let owner = hex::encode(Sha256::digest(user.id.as_bytes()));
    spawn_blocking(move || work(&root.join(owner)))
        .await
        .map_err(|_| STORAGE)?
        .map(Json)
}

async fn list(
    State(root): State<PathBuf>,
    Extension(user): Extension<User>,
) -> Result<Json<Library>, ApiError> {
    with_library(root, user, |folder| {
        let mut items = Vec::new();
        let mut warning = None;
        for entry in entries(folder)? {
            let entry = entry.map_err(|_| STORAGE)?;
            let Some(id) = entry
                .file_name()
                .to_str()
                .filter(|id| valid_id(id))
                .map(str::to_owned)
            else {
                continue;
            };
            if !entry.file_type().map_err(|_| STORAGE)?.is_dir() {
                continue;
            }
            let directory = entry.path();
            if let Some(version) = newest(&directory)? {
                let Some(analysis) = read_version(&directory, &id, version)? else {
                    warning = Some(
                        "Some saved analyses are hidden because their latest version is damaged.",
                    );
                    continue;
                };
                items.push(Summary {
                    id,
                    title: analysis.title,
                    version,
                });
            }
        }
        items.sort_by(|a, b| a.title.cmp(&b.title).then(a.id.cmp(&b.id)));
        Ok(Library { items, warning })
    })
    .await
}

async fn latest(
    State(root): State<PathBuf>,
    Extension(user): Extension<User>,
    path: Result<RoutePath<String>, PathRejection>,
) -> Result<Json<Analysis>, ApiError> {
    let RoutePath(id) = path.map_err(|_| NOT_FOUND)?;
    with_library(root, user, move |folder| read(folder, &id, None)).await
}

async fn previous(
    State(root): State<PathBuf>,
    Extension(user): Extension<User>,
    path: Result<RoutePath<(String, String)>, PathRejection>,
) -> Result<Json<Analysis>, ApiError> {
    let RoutePath((id, version)) = path.map_err(|_| NOT_FOUND)?;
    let version = version.parse().map_err(|_| NOT_FOUND)?;
    with_library(root, user, move |folder| read(folder, &id, Some(version))).await
}

async fn create(
    State(root): State<PathBuf>,
    Extension(user): Extension<User>,
    body: Body,
) -> Result<Json<Analysis>, ApiError> {
    let draft = parse(body, false)?;
    with_library(root, user, move |folder| {
        let mut random = [0; 16];
        getrandom::fill(&mut random).map_err(|_| STORAGE)?;
        let id = hex::encode(random);
        publish(folder, id, draft, 1)
    })
    .await
}

async fn update(
    State(root): State<PathBuf>,
    Extension(user): Extension<User>,
    path: Result<RoutePath<String>, PathRejection>,
    body: Body,
) -> Result<Json<Analysis>, ApiError> {
    let RoutePath(id) = path.map_err(|_| NOT_FOUND)?;
    let draft = parse(body, true)?;
    with_library(root, user, move |folder| {
        let current = read(folder, &id, None)?;
        if Some(current.version) != draft.version {
            return Err(CONFLICT);
        }
        publish(
            folder,
            id,
            draft,
            current.version.checked_add(1).ok_or(STORAGE)?,
        )
    })
    .await
}

fn parse(body: Body, updating: bool) -> Result<Draft, ApiError> {
    let Json(mut draft) =
        body.map_err(|error| ApiError(error.status(), "Invalid analysis request."))?;
    draft.title = draft.title.trim().to_owned();
    if draft.title.is_empty()
        || draft.title.chars().count() > 200
        || draft.title.contains(char::is_control)
        || draft.version.is_some() != updating
        || draft.version == Some(0)
    {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            "Invalid title or version.",
        ));
    }
    if serde_json::to_vec(&(&draft.title, &draft.pgn))
        .map_err(|_| STORAGE)?
        .len()
        > ANALYSIS_BYTES
    {
        return Err(ApiError(
            StatusCode::PAYLOAD_TOO_LARGE,
            "Analysis too large.",
        ));
    }
    Ok(draft)
}

fn valid_id(id: &str) -> bool {
    id.len() == 32
        && id
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

fn entries(folder: &Path) -> Result<impl Iterator<Item = io::Result<fs::DirEntry>>, ApiError> {
    match fs::read_dir(folder) {
        Ok(entries) => Ok(Some(entries).into_iter().flatten()),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None.into_iter().flatten()),
        Err(_) => Err(STORAGE),
    }
}

fn newest(directory: &Path) -> Result<Option<u64>, ApiError> {
    let mut newest = None;
    for entry in entries(directory)? {
        let path = entry.map_err(|_| STORAGE)?.path();
        if path.extension().is_some_and(|ext| ext == "json") {
            let version = path
                .file_stem()
                .and_then(|stem| stem.to_str())
                .and_then(|stem| stem.parse::<u64>().ok())
                .ok_or(STORAGE)?;
            newest = newest.max(Some(version));
        }
    }
    Ok(newest)
}

fn read(folder: &Path, id: &str, version: Option<u64>) -> Result<Analysis, ApiError> {
    if !valid_id(id) {
        return Err(NOT_FOUND);
    }
    let directory = folder.join(id);
    let version = match version {
        Some(version) => version,
        None => newest(&directory)?.ok_or(NOT_FOUND)?,
    };
    read_version(&directory, id, version)?.ok_or(STORAGE)
}

fn read_version(directory: &Path, id: &str, version: u64) -> Result<Option<Analysis>, ApiError> {
    let bytes = fs::read(directory.join(format!("{version}.json"))).map_err(|error| {
        if error.kind() == ErrorKind::NotFound {
            NOT_FOUND
        } else {
            STORAGE
        }
    })?;
    Ok(serde_json::from_slice::<Analysis>(&bytes)
        .ok()
        .filter(|analysis| analysis.id == id && analysis.version == version))
}

fn publish(folder: &Path, id: String, draft: Draft, version: u64) -> Result<Analysis, ApiError> {
    let invalid = || {
        ApiError(
            StatusCode::UNPROCESSABLE_ENTITY,
            "Enter one valid PGN game.",
        )
    };
    if !pgn::is_single_game(draft.pgn.as_bytes()) {
        return Err(invalid());
    }
    let directory = folder.join(&id);
    if version == 1 {
        fs::create_dir_all(folder).map_err(|_| STORAGE)?;
        fs::create_dir(&directory).map_err(|_| STORAGE)?;
    }
    let analysis = Analysis {
        id,
        title: draft.title,
        version,
        pgn: draft.pgn,
    };
    let mut staged = NamedTempFile::new_in(&directory).map_err(|_| STORAGE)?;
    serde_json::to_writer(&mut staged, &analysis).map_err(|_| STORAGE)?;
    staged.as_file().sync_all().map_err(|_| STORAGE)?;
    // Two devices can read the same base. Only one may publish its successor.
    staged
        .persist_noclobber(directory.join(format!("{version}.json")))
        .map_err(|error| {
            if error.error.kind() == ErrorKind::AlreadyExists {
                CONFLICT
            } else {
                STORAGE
            }
        })?;
    Ok(analysis)
}
