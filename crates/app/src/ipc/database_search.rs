//! Searches a verified native collection without holding the board lock.

use std::collections::VecDeque;
use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant, SystemTime};

use serde::Serialize;
use shakmaty::Chess;
use ts_rs::TS;
use zobrist_store::{Database, PositionMatches};

use super::database_collection::database_error;
use super::{FirstStep, Games, Response};

/// A continuation played in the selected collection.
#[derive(Debug, PartialEq, Eq, Serialize, TS)]
pub struct DatabaseMove {
    san: String,
    games: usize,
}

/// The main-line matches for a board position.
#[derive(Debug, PartialEq, Eq, Serialize, TS)]
#[serde(tag = "type")]
pub enum DatabasePositionAnswer {
    /// Each game contributes at its first occurrence of the position.
    Matches {
        /// Includes games ending here.
        total: usize,
        /// Most frequently played first.
        moves: Vec<DatabaseMove>,
    },
    /// The board changed or the collection could not be read.
    Refused {
        /// The message to display.
        reason: String,
    },
}

impl Games {
    pub(super) fn search_database(&self, game: usize, revision: usize, path: PathBuf) -> FirstStep {
        let current = move |games: &Games| {
            games
                .open_games
                .get(&game)
                .is_some_and(|open| open.position.revision == revision)
        };
        let changed = || Response::SearchDatabasePosition {
            answer: DatabasePositionAnswer::Refused {
                reason: "The board position has changed.".to_owned(),
            },
        };
        if !current(self) {
            return FirstStep::Answer(Box::new(changed()));
        }
        let position = self.open_games[&game].editor.position().clone();
        FirstStep::blocking_work(move || {
            let answer = match search(&path, &position) {
                Ok(matches) => DatabasePositionAnswer::Matches {
                    total: matches.total,
                    moves: matches
                        .moves
                        .into_iter()
                        .map(|row| DatabaseMove {
                            san: row.san,
                            games: row.games,
                        })
                        .collect(),
                },
                Err(error) => DatabasePositionAnswer::Refused {
                    reason: error.to_string(),
                },
            };
            move |games: &mut Games| {
                if current(games) {
                    Response::SearchDatabasePosition { answer }
                } else {
                    changed()
                }
            }
        })
    }
}

#[derive(PartialEq, Eq)]
struct Revision {
    length: u64,
    modified: SystemTime,
    created: Option<SystemTime>,
    tail: Vec<u8>,
    #[cfg(windows)]
    identity: same_file::Handle,
    #[cfg(unix)]
    identity: (u64, u64, i64, i64),
}

impl Revision {
    fn read(path: &Path) -> io::Result<(Self, File)> {
        let mut options = File::options();
        options.read(true);
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt as _;
            // Permit renaming and replacement, but never mix indexed data with in-place writes.
            const READ_AND_DELETE: u32 = 1 | 4;
            options.share_mode(READ_AND_DELETE);
        }
        let mut file = options.open(path)?;
        #[cfg(windows)]
        let identity = same_file::Handle::from_file(file.try_clone()?)?;
        let metadata = file.metadata()?;
        #[cfg(unix)]
        let identity = {
            use std::os::unix::fs::MetadataExt;
            (
                metadata.dev(),
                metadata.ino(),
                metadata.ctime(),
                metadata.ctime_nsec(),
            )
        };
        // Include the end of the file, where native collections carry their checksums.
        // This distinguishes replacements even on a volume with coarse timestamps.
        let length = metadata.len();
        let start = length.saturating_sub(256);
        file.seek(SeekFrom::Start(start))?;
        let mut tail = vec![0; usize::try_from(length - start).map_err(io::Error::other)?];
        file.read_exact(&mut tail)?;
        Ok((
            Self {
                length,
                modified: metadata.modified()?,
                created: metadata.created().ok(),
                tail,
                #[cfg(any(unix, windows))]
                identity,
            },
            file,
        ))
    }
}

struct Verified {
    revision: Revision,
    opened: Instant,
    database: Database,
}

type Slot = Arc<Mutex<Option<Verified>>>;
static OPEN: Mutex<VecDeque<(PathBuf, Slot)>> = Mutex::new(VecDeque::new());

fn search(path: &Path, position: &Chess) -> io::Result<PositionMatches> {
    let mut files = OPEN.lock().unwrap_or_else(PoisonError::into_inner);
    let slot = files
        .iter()
        .position(|(key, _)| key == path)
        .and_then(|index| files.remove(index))
        .map_or_else(Slot::default, |(_, slot)| slot);
    files.push_front((path.to_owned(), Arc::clone(&slot)));
    files.truncate(4);
    drop(files);

    let mut cached = slot.lock().unwrap_or_else(PoisonError::into_inner);
    let (revision, reader) =
        Revision::read(path).map_err(|error| io::Error::new(error.kind(), "File unavailable"))?;
    if cached.as_ref().is_some_and(|file| {
        file.revision != revision || file.opened.elapsed() >= Duration::from_mins(15)
    }) {
        *cached = None;
    }
    let file = match &mut *cached {
        Some(file) => file,
        None => cached.insert(Verified {
            database: Database::from_file(reader).map_err(database_error)?,
            revision,
            opened: Instant::now(),
        }),
    };
    let error = match file.database.search_position(position) {
        Err(error) => database_error(error),
        Ok(matches) if Revision::read(path).is_ok_and(|(current, _)| current == file.revision) => {
            return Ok(matches);
        }
        Ok(_) => io::Error::other("The collection changed during the search. Please retry."),
    };
    *cached = None;
    Err(error)
}

#[cfg(test)]
mod tests {
    use std::{env, fs, process};

    use serde_json::json;
    use zobrist_store::import_pgn;

    use super::*;
    use crate::ipc::{Request, SaveHistory};

    #[test]
    fn searches_the_displayed_revision_and_refreshes_a_replaced_collection() -> io::Result<()> {
        let directory = env::temp_dir().join(format!("zobrist-moves-{}", process::id()));
        fs::create_dir(&directory)?;
        let source = directory.join("line.pgn");
        let path = directory.join("Club.zobrist");
        let replacement = directory.join("Other.zobrist");
        for (file, line) in [(&path, "1. e4 e5"), (&replacement, "1. d4 d5")] {
            fs::write(&source, format!("[Result \"*\"]\n\n{line} *\n"))?;
            import_pgn(&source, file, |_| Ok(())).unwrap();
        }
        let mut games = Games::default();
        let game = games.open_pgn("[Result \"*\"]\n\n1. e4 *").unwrap().game;
        let search = |revision| -> Request {
            serde_json::from_value(json!({
                "type": "SearchDatabasePosition", "game": game, "revision": revision, "path": path
            }))
            .unwrap()
        };
        let FirstStep::BlockingWork(work) = games.begin(search(0), &SaveHistory::Disabled) else {
            return Err(io::Error::other("The search held the board lock"));
        };
        let finish = work();
        assert_eq!(
            json!(games.answer(Request::GoTo {
                game,
                place: vec![0]
            }))["picture"]["revision"],
            1
        );
        let changed = json!({"type": "SearchDatabasePosition", "answer": {
            "type": "Refused", "reason": "The board position has changed."
        }});
        assert_eq!(json!(finish(&mut games)), changed);
        assert_eq!(json!(games.answer(search(0))), changed);
        assert_eq!(
            json!(games.answer(search(1))),
            json!({"type": "SearchDatabasePosition",
            "answer": {"type": "Matches", "total": 1, "moves": [{"san": "e5", "games": 1}]}})
        );
        fs::rename(&replacement, &path)?;
        assert_eq!(
            json!(games.answer(search(1))),
            json!({"type": "SearchDatabasePosition",
            "answer": {"type": "Matches", "total": 0, "moves": []}})
        );
        fs::remove_file(&path)?;
        assert_eq!(
            json!(games.answer(search(1))),
            json!({"type": "SearchDatabasePosition",
            "answer": {"type": "Refused", "reason": "File unavailable"}})
        );
        fs::remove_dir_all(directory)
    }
}
