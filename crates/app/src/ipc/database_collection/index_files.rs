//! Position indexes, written in the background beside large collections.
use std::collections::BTreeSet;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError, Weak};
use std::thread::{self, JoinHandle};

use zobrist_store::{Database, PendingWrite, position_index_path};

use crate::ipc::RunningWrite;

use super::open_files;

// An index in memory answers searches of smaller collections without a noticeable wait.
const LARGE_COLLECTION: u64 = 50_000;

struct Writer {
    running: Weak<PendingWrite>,
    /// Collections and their size when they were tried. A folder that cannot hold an index is
    /// not tried again with every search.
    tried: BTreeSet<(PathBuf, u64)>,
}

static WRITER: Mutex<Writer> = Mutex::new(Writer {
    running: Weak::new(),
    tried: BTreeSet::new(),
});

/// Lets searches use the index beside the collection, if there is one for these games.
pub(super) fn attach(path: &Path, database: &mut Database) -> bool {
    database
        .use_position_index(&position_index_path(path))
        .unwrap_or(false)
}

/// Starts to write the missing index of a large collection, one collection at a time.
pub(super) fn request(path: &Path, database: &Database) {
    if database.game_count() >= LARGE_COLLECTION {
        // Without another thread searches stay as they are.
        start(path, database).ok();
    }
}

fn start(path: &Path, database: &Database) -> io::Result<Option<JoinHandle<()>>> {
    let mut writer = WRITER.lock().unwrap_or_else(PoisonError::into_inner);
    if writer.running.strong_count() > 0
        || !writer
            .tried
            .insert((path.to_owned(), database.game_count()))
    {
        return Ok(None);
    }
    let write = RunningWrite::default();
    writer.running = Arc::downgrade(write.permission());
    let (path, database) = (path.to_owned(), database.clone());
    thread::Builder::new()
        .name("position-index".to_owned())
        .spawn(move || {
            let index = position_index_path(&path);
            let written = database.write_position_index(&index, write.permission());
            drop(write);
            if written.is_ok() {
                open_files::attach_index(&path);
            }
        })
        .map(Some)
}

/// Gives up an unfinished index before the app closes. The next search starts it again.
pub(in crate::ipc) fn stop() {
    let running = WRITER
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .running
        .upgrade();
    if let Some(task) = running {
        task.abandon();
        task.finish_abandoning();
    }
}

#[cfg(test)]
mod tests {
    use std::fs;

    use serde_json::json;
    use shakmaty::{Chess, Outcome};
    use zobrist_core::game::GameBuilder;
    use zobrist_store::DatabaseWriter;

    use crate::ipc::SharedGames;

    use super::*;

    #[test]
    fn closing_the_app_leaves_a_complete_index_or_none() -> io::Result<()> {
        let folder = tempfile::tempdir()?;
        let path = folder.path().join("games.zobrist");
        let mut writer = DatabaseWriter::create(&path)?;
        let mut game = GameBuilder::new(Vec::new(), Chess::new());
        for _ in 0..20 {
            for san in ["Nf3", "Nf6", "Ng1", "Ng8"] {
                game.play(san.parse().unwrap()).unwrap();
            }
        }
        let game = game.finish(Outcome::Unknown);
        for _ in 0..2000 {
            writer.push(&game)?;
        }
        writer.finish()?;
        let mut database = Database::open(&path).unwrap();
        let writing = start(&path, &database)?.expect("nothing else writes an index");
        assert!(start(&folder.path().join("other"), &database)?.is_none());

        let answer = SharedGames::default().prepare_to_close(false);
        assert_eq!(
            json!(answer),
            json!({"type":"PrepareToClose", "message":null})
        );
        writing.join().unwrap();
        let complete = position_index_path(&path).exists();
        assert_eq!(attach(&path, &mut database), complete);
        assert_eq!(
            fs::read_dir(folder.path())?.count(),
            1 + usize::from(complete)
        );
        Ok(())
    }
}
