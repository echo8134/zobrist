//! How the server itself is doing, for the administrators.

use std::path::Path;

use axum::extract::State;
use axum::middleware;
use axum::routing::get;
use axum::{Json, Router};
use serde::Serialize;

use crate::administration::authorize;
use crate::storage::Storage;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Status {
    version: &'static str,
    /// Seconds since 1970.
    started: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    memory_bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    disk: Option<Disk>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Disk {
    total_bytes: u64,
    free_bytes: u64,
}

impl Status {
    pub(super) fn read(started: u64, storage: &Storage) -> Self {
        Self {
            version: env!("CARGO_PKG_VERSION"),
            started,
            memory_bytes: memory(),
            disk: disk(storage.root()),
        }
    }
}

pub(super) fn routes(storage: Storage, started: u64) -> Router {
    Router::new()
        .route(
            "/admin/server",
            get(move |State(storage): State<Storage>| async move {
                Json(Status::read(started, &storage))
            }),
        )
        .route_layer(middleware::from_fn_with_state(storage.clone(), authorize))
        .with_state(storage)
}

/// Without the pages of collections that the system keeps while there is room.
fn memory() -> Option<u64> {
    let status = std::fs::read_to_string("/proc/self/status").ok()?;
    let line = status
        .lines()
        .find_map(|line| line.strip_prefix("RssAnon:"))?;
    let kilobytes: u64 = line.trim().strip_suffix(" kB")?.parse().ok()?;
    Some(kilobytes * 1024)
}

/// The folder of the accounts appears with the first one, on the same disk as the one around it.
#[cfg(unix)]
fn disk(accounts: &Path) -> Option<Disk> {
    let disk = [Some(accounts), accounts.parent()]
        .into_iter()
        .flatten()
        .find_map(|folder| rustix::fs::statvfs(folder).ok())?;
    Some(Disk {
        total_bytes: disk.f_blocks * disk.f_frsize,
        free_bytes: disk.f_bavail * disk.f_frsize,
    })
}

#[cfg(not(unix))]
fn disk(_accounts: &Path) -> Option<Disk> {
    None
}
