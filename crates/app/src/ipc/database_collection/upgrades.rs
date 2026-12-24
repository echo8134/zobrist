//! Collections of earlier versions, written again in the current format when first opened.
use std::io;
use std::path::Path;
use std::sync::{Arc, Mutex, PoisonError, Weak};

use zobrist_store::{PendingWrite, upgrade_database};

use crate::ipc::RunningWrite;

struct Upgrades {
    running: Weak<PendingWrite>,
    closing: bool,
}

static UPGRADES: Mutex<Upgrades> = Mutex::new(Upgrades {
    running: Weak::new(),
    closing: false,
});

/// Writes a collection of an earlier version again in the current format, one at a time, because
/// the index of a large one takes every core and much memory.
pub(super) fn upgrade(path: &Path) -> io::Result<()> {
    static ONE: Mutex<()> = Mutex::new(());
    let _one = ONE.lock().unwrap_or_else(PoisonError::into_inner);
    let write = RunningWrite::default();
    {
        let mut upgrades = UPGRADES.lock().unwrap_or_else(PoisonError::into_inner);
        if upgrades.closing {
            return Err(io::ErrorKind::Interrupted.into());
        }
        upgrades.running = Arc::downgrade(write.permission());
    }
    upgrade_database(path, write.permission())
}

/// Gives up an unfinished upgrade and starts no other one while the app closes. The collection
/// stays as it was, and the next session starts again.
pub(in crate::ipc) fn stop() {
    let mut upgrades = UPGRADES.lock().unwrap_or_else(PoisonError::into_inner);
    upgrades.closing = true;
    let running = upgrades.running.upgrade();
    drop(upgrades);
    if let Some(task) = running {
        task.abandon();
        task.finish_abandoning();
    }
}

/// Allows upgrades again when the app could not close.
pub(in crate::ipc) fn resume() {
    let mut upgrades = UPGRADES.lock().unwrap_or_else(PoisonError::into_inner);
    upgrades.closing = false;
}
