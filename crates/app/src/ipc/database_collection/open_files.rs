//! Short-lived handles to verified, immutable native collections.
use std::collections::VecDeque;
use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant, SystemTime};

use zobrist_store::{Database, OpenError, PositionComparison};

use super::{database_error, index_files};

// Compare usually needs a small number of active sources. Never keep a handle per
// registered collection, and never hold the whole cache locked during file I/O.
const CAPACITY: usize = 4;
const REVERIFY: Duration = Duration::from_mins(15);

#[derive(PartialEq, Eq)]
struct Revision {
    length: u64,
    modified: SystemTime,
    created: Option<SystemTime>,
    head: [u8; 20],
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
        // The start says where the collection ends. An append in place changes it last.
        let mut head = [0; 20];
        let count = file.read(&mut head)?;
        head[count..].fill(0);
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
                head,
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

#[derive(Default)]
struct Slot {
    file: Mutex<Option<Verified>>,
}

static OPEN: Mutex<VecDeque<(PathBuf, Arc<Slot>)>> = Mutex::new(VecDeque::new());

fn slot(path: &Path) -> Arc<Slot> {
    let mut files = OPEN.lock().unwrap_or_else(PoisonError::into_inner);
    let slot = files
        .iter()
        .position(|(key, _)| key == path)
        .and_then(|index| files.remove(index))
        .map_or_else(|| Arc::new(Slot::default()), |(_, slot)| slot);
    files.push_front((path.to_owned(), Arc::clone(&slot)));
    let expired = (files.len() > CAPACITY).then(|| files.pop_back());
    drop(files);
    drop(expired);
    slot
}

pub(super) fn open(path: &Path, rank: usize) -> io::Result<Database> {
    Ok(verified_source(path, rank)?.0)
}

fn verified_source(path: &Path, rank: usize) -> io::Result<(Database, Revision)> {
    // Overflow sources must not evict the same four hot indexes on every comparison.
    let slot = if rank < CAPACITY {
        slot(path)
    } else {
        Arc::new(Slot::default())
    };
    let mut file = slot.file.lock().unwrap_or_else(PoisonError::into_inner);
    let (revision, reader) =
        Revision::read(path).map_err(|error| io::Error::new(error.kind(), "File unavailable"))?;
    let known = file
        .take()
        .filter(|verified| verified.opened.elapsed() < REVERIFY);
    let (database, opened) = match known {
        Some(verified) if verified.revision == revision => {
            let database = verified.database.clone();
            *file = Some(verified);
            return Ok((database, revision));
        }
        // After an append in place only the added games are read and verified.
        Some(verified) => (verified.database.reopen(reader), verified.opened),
        None => (Database::from_file(reader), Instant::now()),
    };
    let mut database = database.map_err(database_error)?;
    let (current, _) = Revision::read(path)?;
    if current != revision {
        return Err(io::Error::other(
            "The collection changed while it was being opened. Please retry.",
        ));
    }
    index_files::attach(path, &mut database);
    *file = Some(Verified {
        revision,
        opened,
        database: database.clone(),
    });
    Ok((database, current))
}

pub(in crate::ipc) fn with_position_source(
    path: &Path,
    scan: impl FnOnce(Database) -> Result<PositionComparison, OpenError>,
) -> io::Result<PositionComparison> {
    super::file_name(path)?;
    let (database, revision) = verified_source(path, 0)?;
    let matches = scan(database.clone()).map_err(database_error)?;
    index_files::request(path, &database);
    if Revision::read(path).is_ok_and(|(current, _)| current == revision) {
        Ok(matches)
    } else {
        Err(io::Error::other(
            "The collection changed during the search. Please retry.",
        ))
    }
}

/// Lets the next searches of an open collection use the index that was just written.
pub(super) fn attach_index(path: &Path) {
    let slot = OPEN
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .iter()
        .find(|(key, _)| key == path)
        .map(|(_, slot)| Arc::clone(slot));
    if let Some(slot) = slot
        && let Some(verified) = &mut *slot.file.lock().unwrap_or_else(PoisonError::into_inner)
    {
        index_files::attach(path, &mut verified.database);
    }
}

pub(super) fn forget(path: &Path) {
    OPEN.lock()
        .unwrap_or_else(PoisonError::into_inner)
        .retain(|(key, _)| key != path);
}

#[cfg(test)]
mod tests {
    use super::*;
    use shakmaty::{Chess, Outcome};
    use std::{env, fs, process, thread};
    use zobrist_core::game::GameBuilder;
    use zobrist_store::DatabaseWriter;

    #[cfg(windows)]
    #[test]
    fn cached_game_bytes_cannot_be_overwritten_while_in_use() -> io::Result<()> {
        let root = env::temp_dir().join(format!("zobrist-protect-{}", process::id()));
        fs::create_dir(&root)?;
        let path = root.join("games.zobrist");
        DatabaseWriter::create(&path)?.finish()?;
        let reader = open(&path, 0)?;
        forget(&path);
        assert!(File::options().write(true).open(&path).is_err());
        drop(reader);
        drop(File::options().write(true).open(&path)?);
        fs::remove_dir_all(root)
    }

    #[test]
    fn large_comparisons_reuse_the_full_cache_budget() -> io::Result<()> {
        let root = env::temp_dir().join(format!("zobrist-many-{}", process::id()));
        fs::create_dir(&root)?;
        let paths = (0..=CAPACITY)
            .map(|index| root.join(format!("{index}.zobrist")))
            .collect::<Vec<_>>();
        for path in &paths {
            DatabaseWriter::create(path)?.finish()?;
        }
        let cached = || {
            OPEN.lock()
                .unwrap_or_else(PoisonError::into_inner)
                .iter()
                .filter(|(key, _)| paths.contains(key))
                .map(|(_, slot)| Arc::clone(slot))
                .collect::<Vec<_>>()
        };
        let _first = super::super::open_comparison(&paths)?;
        let before = cached();
        let _second = super::super::open_comparison(&paths)?;
        let shared = cached()
            .iter()
            .filter(|item| before.iter().any(|old| Arc::ptr_eq(item, old)))
            .count();
        assert_eq!(shared, CAPACITY);
        for path in &paths {
            forget(path);
        }
        fs::remove_dir_all(root)
    }

    #[test]
    fn refuses_matches_when_the_collection_is_replaced_during_search() -> io::Result<()> {
        let root = env::temp_dir().join(format!("zobrist-scan-{}", process::id()));
        fs::create_dir(&root)?;
        let path = root.join("games.zobrist");
        let pgn = root.join("games.pgn");
        fs::write(&pgn, "[Event \"Original\"]\n\n1. e4 *\n")?;
        zobrist_store::import_pgn(&pgn, &path, |_| Ok(())).unwrap();
        let other = root.join("other.zobrist");
        DatabaseWriter::create(&other)?.finish()?;
        let result = with_position_source(&path, |database| {
            Database::compare_position_by_source(
                &[database],
                &shakmaty::Chess::new(),
                None,
                None,
                std::num::NonZeroUsize::MIN,
                |_| {
                    fs::rename(&other, &path).unwrap();
                    None
                },
            )
        });
        forget(&path);
        fs::remove_dir_all(root)?;
        assert_eq!(
            result.unwrap_err().to_string(),
            "The collection changed during the search. Please retry."
        );
        Ok(())
    }

    #[test]
    fn shows_a_game_added_in_place_and_still_notices_damage() -> io::Result<()> {
        let root = env::temp_dir().join(format!("zobrist-grown-cache-{}", process::id()));
        fs::create_dir(&root)?;
        let path = root.join("games.zobrist");
        let mut long = GameBuilder::new(Vec::new(), Chess::new());
        // Only a collection of more than 16 MiB keeps its games where they are.
        long.comment("0123456789".repeat(1_700_000));
        let mut writer = DatabaseWriter::create(&path)?;
        writer.push(&long.finish(Outcome::Unknown))?;
        writer.finish()?;
        let prior = open(&path, 0)?;
        let game = GameBuilder::new(Vec::new(), Chess::new()).finish(Outcome::Unknown);
        for number in 2..4 {
            zobrist_store::append_database_game(&path, &game)?;
            let current = open(&path, 0)?;
            assert_eq!(current.game_count(), number);
            #[cfg(unix)]
            assert_eq!(current.file_identity()?, prior.file_identity()?);
        }
        assert_eq!(prior.game_count(), 1);
        drop(prior);

        let mut bytes = fs::read(&path)?;
        bytes[1_000] ^= 1;
        fs::write(&path, bytes)?;
        assert!(open(&path, 0).is_err());
        forget(&path);
        fs::remove_dir_all(root)
    }

    #[test]
    fn a_large_collection_gets_an_index_that_later_searches_and_sessions_use() -> io::Result<()> {
        let root = tempfile::tempdir()?;
        let write = |name: &str, games: usize| -> io::Result<PathBuf> {
            let path = root.path().join(name);
            let mut writer = DatabaseWriter::create(&path)?;
            let game = GameBuilder::new(Vec::new(), Chess::new()).finish(Outcome::Unknown);
            for _ in 0..games {
                writer.push(&game)?;
            }
            writer.finish()?;
            Ok(path)
        };
        let search = |path: &Path| {
            with_position_source(path, |database| {
                let page = std::num::NonZeroUsize::MIN;
                Database::compare_position(&[database], &Chess::new(), None, None, page)
            })
            .map(|found| found.total)
        };
        let indexed = |path: &Path| {
            let slot = slot(path);
            let file = slot.file.lock().unwrap_or_else(PoisonError::into_inner);
            file.as_ref()
                .is_some_and(|verified| verified.database.has_position_index())
        };
        let small = write("small.zobrist", 49_999)?;
        assert_eq!(search(&small)?, 49_999);
        let large = write("large.zobrist", 50_000)?;
        assert_eq!(search(&large)?, 50_000);
        let started = Instant::now();
        // A search starts no index while another one is being written.
        while !indexed(&large) && started.elapsed() < Duration::from_mins(1) {
            thread::sleep(Duration::from_millis(10));
            assert_eq!(search(&large)?, 50_000);
        }
        assert!(indexed(&large));
        assert_eq!(search(&large)?, 50_000);

        // The next session finds the file.
        forget(&large);
        assert_eq!(search(&large)?, 50_000);
        assert!(indexed(&large));

        assert!(!indexed(&small));
        let mut names: Vec<_> = fs::read_dir(root.path())?
            .map(|entry| entry.map(|entry| entry.file_name()))
            .collect::<io::Result<_>>()?;
        names.sort();
        assert_eq!(
            names,
            ["large.zobrist", "large.zobrist.positions", "small.zobrist"]
        );
        forget(&small);
        forget(&large);
        Ok(())
    }

    #[test]
    fn refreshes_after_replacement_and_refuses_a_missing_or_damaged_source() -> io::Result<()> {
        let root = env::temp_dir().join(format!("zobrist-open-cache-{}", process::id()));
        fs::create_dir(&root)?;
        let path = root.join("games.zobrist");
        DatabaseWriter::create(&path)?.finish()?;
        let prior = open(&path, 0)?;
        assert_eq!(prior.game_count(), 0);
        assert_eq!(open(&path, 0)?.game_count(), 0);
        fs::rename(&path, root.join("old.zobrist"))?;
        assert!(open(&path, 0).is_err());
        fs::write(&path, b"not a collection")?;
        assert!(open(&path, 0).is_err());
        fs::remove_file(&path)?;
        let pgn = root.join("sample.pgn");
        fs::write(&pgn, "[Event \"New\"]\n\n1. e4 *\n")?;
        zobrist_store::import_pgn(&pgn, &path, |_| Ok(()))
            .map_err(|e| io::Error::other(format!("{e:?}")))?;
        assert_eq!(open(&path, 0)?.game_count(), 1);
        assert_eq!(prior.game_count(), 0);
        forget(&path);
        drop(prior);
        fs::remove_dir_all(root)
    }
}
