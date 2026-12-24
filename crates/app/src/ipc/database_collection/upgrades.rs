//! Collections of earlier versions, written again in the current format when first opened.
use std::collections::BTreeMap;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, SendError};
use std::sync::{Arc, Mutex, PoisonError, Weak};
use std::thread;
use std::time::Duration;

use zobrist_store::{PendingWrite, upgrade_database};

use crate::ipc::RunningWrite;

/// How long a player waits for an answer before zobrist says why it takes longer.
const WAIT: Duration = Duration::from_secs(2);

struct Upgrades {
    running: Weak<PendingWrite>,
    closing: bool,
    /// Why upgrades failed after their player had stopped waiting.
    failed: BTreeMap<PathBuf, io::Error>,
}

static UPGRADES: Mutex<Upgrades> = Mutex::new(Upgrades {
    running: Weak::new(),
    closing: false,
    failed: BTreeMap::new(),
});

/// Held during an upgrade, because the index of a large collection takes every core.
static ONE: Mutex<()> = Mutex::new(());

/// Writes a collection of an earlier version again in the current format. A large one takes
/// minutes, so this returns an error that says so and goes on in the background.
pub(super) fn upgrade(path: &Path) -> io::Result<()> {
    let mut upgrades = UPGRADES.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some(error) = upgrades.failed.remove(path) {
        return Err(error);
    }
    drop(upgrades);
    let (finished, result) = mpsc::channel();
    let path = path.to_owned();
    thread::Builder::new()
        .name("upgrade".to_owned())
        .spawn(move || {
            if let Err(SendError(Err(error))) = finished.send(upgrade_alone(&path)) {
                let mut upgrades = UPGRADES.lock().unwrap_or_else(PoisonError::into_inner);
                upgrades.failed.insert(path, error);
            }
        })?;
    result.recv_timeout(WAIT).unwrap_or_else(|_| {
        Err(io::Error::new(
            io::ErrorKind::ResourceBusy,
            "zobrist is converting this collection to its new file format. That happens once and takes a few minutes for a large one. Try again then.",
        ))
    })
}

fn upgrade_alone(path: &Path) -> io::Result<()> {
    let _one = ONE.lock().unwrap_or_else(PoisonError::into_inner);
    let write = RunningWrite::default();
    {
        let mut upgrades = UPGRADES.lock().unwrap_or_else(PoisonError::into_inner);
        if upgrades.closing {
            return Err(io::ErrorKind::Interrupted.into());
        }
        upgrades.running = Arc::downgrade(write.permission());
    }
    // Another request for the same collection can have upgraded it in the meantime.
    upgrade_database(path, write.permission()).map_err(|error| {
        let reason =
            "This collection has the file format of an earlier zobrist and could not be converted.";
        io::Error::new(error.kind(), format!("{reason} {error}"))
    })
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

#[cfg(test)]
mod tests {
    use std::fs;

    use zobrist_store::Database;

    use crate::ipc::SharedGames;

    use super::*;

    const EARLIER: &[u8] = include_bytes!("../../../../store/tests/fixtures/version-1.zobrist");

    #[test]
    fn closing_the_app_leaves_the_collection_as_it_was() -> io::Result<()> {
        let root = tempfile::tempdir()?;
        let path = root.path().join("games.zobrist");
        fs::write(&path, EARLIER)?;
        let games = SharedGames::default();
        games.prepare_to_close(false);
        assert_eq!(
            upgrade(&path).unwrap_err().kind(),
            io::ErrorKind::Interrupted
        );
        assert_eq!(fs::read(&path)?, EARLIER);

        // The app stays open if it cannot save its boards.
        games.resume_writes();
        upgrade(&path)?;
        assert_eq!(Database::open(&path).unwrap().game_count(), 2);
        assert_eq!(fs::read_dir(root.path())?.count(), 1);
        Ok(())
    }

    #[test]
    fn a_long_upgrade_goes_on_after_its_request_and_reports_a_failure_later() -> io::Result<()> {
        let root = tempfile::tempdir()?;
        let sound = root.path().join("sound.zobrist");
        let damaged = root.path().join("damaged.zobrist");
        fs::write(&sound, EARLIER)?;
        fs::write(&damaged, &EARLIER[..EARLIER.len() - 1])?;
        let one = ONE.lock().unwrap();
        for path in [&sound, &damaged] {
            assert_eq!(
                upgrade(path).unwrap_err().to_string(),
                "zobrist is converting this collection to its new file format. That happens once and takes a few minutes for a large one. Try again then."
            );
        }
        drop(one);
        while UPGRADES.lock().unwrap().failed.is_empty() || Database::open(&sound).is_err() {
            thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(
            upgrade(&damaged).unwrap_err().to_string(),
            "This collection has the file format of an earlier zobrist and could not be converted. damaged zobrist database"
        );
        assert!(UPGRADES.lock().unwrap().failed.is_empty());
        Ok(())
    }
}
