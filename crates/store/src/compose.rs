//! Create collections and append games through staged writes.
use std::collections::BTreeSet;
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};

use zobrist_core::game::Game;

use crate::{Database, DatabaseWriter, PendingWrite};

impl Database {
    /// Volume and file number of the snapshot, even after its path has been reused.
    pub fn file_identity(&self) -> io::Result<[u64; 2]> {
        let file = self
            .file
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        file_identity(&file)
    }
}

#[cfg(windows)]
fn file_identity(file: &File) -> io::Result<[u64; 2]> {
    let info = winapi_util::file::information(file)?;
    Ok([info.volume_serial_number(), info.file_index()])
}

#[cfg(unix)]
fn file_identity(file: &File) -> io::Result<[u64; 2]> {
    use std::os::unix::fs::MetadataExt as _;
    let info = file.metadata()?;
    Ok([info.dev(), info.ino()])
}

/// A published append. A directory sync warning must never prompt a second append.
#[derive(Debug)]
pub struct AppendedGame {
    /// One-based number of the new game.
    pub number: u64,
    /// The identity of the verified replacement before it became visible.
    pub file_identity: [u64; 2],
    /// The new file is visible but the directory could not be flushed to disk.
    pub sync_error: Option<io::Error>,
}

/// Append one game to an existing collection and report publication and durability.
/// Open databases remain snapshots. Reopen the path to see the new game and indexes.
pub fn append_database_game(path: &Path, game: &Game) -> io::Result<AppendedGame> {
    append_database_game_excluding(path, game, None)
}

/// As for [`append_database_game`], but never append to the original collection of a copy.
pub fn append_database_game_excluding(
    path: &Path,
    game: &Game,
    original_file: Option<[u64; 2]>,
) -> io::Result<AppendedGame> {
    let path = std::path::absolute(path)?;
    if !fs::symlink_metadata(&path)?.is_file() {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let parent = crate::open_directory(path.parent().ok_or(io::ErrorKind::InvalidInput)?)?;
    let mut options = File::options();
    options.read(true);
    #[cfg(unix)]
    options.write(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt as _;
        // The desktop's cached readers allow replacement but deny in-place writes.
        const READ_AND_DELETE: u32 = 1 | 4;
        options.share_mode(READ_AND_DELETE);
    }
    let source = options.open(&path)?;
    if let Some(identity) = original_file
        && identity == file_identity(&source)?
    {
        return Err(io::Error::other(
            "Choose a different database to keep the source unchanged.",
        ));
    }
    let original = source.metadata()?;
    if original.permissions().readonly() {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    let mut input = Database::from_file(source.try_clone()?).map_err(io::Error::other)?;
    let number = input.game_count() + 1;
    let task = PendingWrite::default();
    let mut writer = DatabaseWriter::stage(&path, &task)?;
    for previous in input.games().map_err(io::Error::other)? {
        writer.push(&previous.map_err(io::Error::other)?)?;
    }
    drop(input);
    writer.push(game)?;
    let prepared = writer.prepare_segment(&task)?;
    fs::set_permissions(&prepared, original.permissions())?;

    let file_identity = verify_append(&path, &prepared, number, game)?;
    publish_append(&path, &prepared, &source, &original)?;
    drop(writer);
    Ok(AppendedGame {
        number,
        file_identity,
        sync_error: parent.sync_all().err(),
    })
}

fn verify_append(path: &Path, prepared: &Path, number: u64, game: &Game) -> io::Result<[u64; 2]> {
    let mut result = Database::open(prepared).map_err(io::Error::other)?;
    let identity = result.file_identity()?;
    let mut current = Database::open(path).map_err(io::Error::other)?;
    if result.game_count() != number || current.game_count() + 1 != number {
        return Err(changed_collection());
    }
    let mut written = result.games().map_err(io::Error::other)?;
    let mut next = || written.next().transpose().map_err(io::Error::other);
    for previous in current.games().map_err(io::Error::other)? {
        if next()? != Some(previous.map_err(io::Error::other)?) {
            return Err(changed_collection());
        }
    }
    if next()?.as_ref() != Some(game) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "The new game did not read back unchanged.",
        ));
    }
    Ok(identity)
}

fn publish_append(
    path: &Path,
    prepared: &Path,
    source: &File,
    original: &fs::Metadata,
) -> io::Result<()> {
    #[cfg(windows)]
    {
        use std::io::{Seek, SeekFrom};

        // A replacement may have the same size and timestamps. Compare all seven part checksums.
        const FOOTER: usize = crate::TABLE_BYTES + 4;
        let footer = |mut file: &File| {
            file.seek(SeekFrom::Start(
                original.len().saturating_sub(FOOTER as u64),
            ))?;
            crate::read_bytes::<FOOTER>(&mut file)
        };
        if footer(source)? != footer(&File::open(path)?)? {
            return Err(changed_collection());
        }
    }
    // A Windows exclusive lock would block readers during preparation. Check the path
    // under the lock in case another append already published a longer collection.
    source.try_lock()?;
    let current = fs::symlink_metadata(path)?;
    if !current.is_file()
        || current.len() != original.len()
        || current.modified()? != original.modified()?
        || current.created().ok() != original.created().ok()
        || current.permissions() != original.permissions()
    {
        return Err(changed_collection());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt as _;
        if current.dev() != original.dev()
            || current.ino() != original.ino()
            || current.ctime() != original.ctime()
            || current.ctime_nsec() != original.ctime_nsec()
        {
            return Err(changed_collection());
        }
    }
    fs::rename(prepared, path)
}

fn changed_collection() -> io::Error {
    io::Error::other("The collection changed while the game was being saved. Please retry.")
}

/// With no sources create an empty database. A single input is a verified, byte-identical
/// copy. Two or more are streamed in order, preserving annotations and duplicate games.
/// The owner must call [`PendingWrite::finish`] once registration is complete.
pub fn compose_collection(
    sources: &[PathBuf],
    destination: &Path,
    task: &PendingWrite,
) -> io::Result<u64> {
    if sources.iter().collect::<BTreeSet<_>>().len() != sources.len() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Select each source only once.",
        ));
    }
    task.check()?;
    if let [source] = sources {
        return copy_verified(source, destination, task);
    }
    let mut output = DatabaseWriter::create_for_task(destination, task)?;
    let mut count = 0;
    for path in sources {
        task.check()?;
        let problem =
            |error| io::Error::other(format!("Could not read {}: {error}", path.display()));
        let mut input = Database::open(path).map_err(problem)?;
        for game in input.games().map_err(problem)? {
            task.check()?;
            output.push(&game.map_err(problem)?)?;
            count += 1;
        }
    }
    output.finish_for_task(task, || ())?;
    Ok(count)
}

fn copy_verified(source: &Path, destination: &Path, task: &PendingWrite) -> io::Result<u64> {
    let target = std::path::absolute(destination)?;
    if target.try_exists()? {
        return Err(io::ErrorKind::AlreadyExists.into());
    }
    let mut input = File::open(source)?;
    let (staging, mut file) = task.stage(&target, |directory| {
        let file = File::create_new(directory.0.join("copy"))?;
        Ok((directory, file))
    })?;
    let mut buffer = vec![0; 128 * 1024];
    loop {
        task.check()?;
        let read = input.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        file.write_all(&buffer[..read])?;
    }
    file.sync_all()?;
    drop(file);
    let path = staging.0.join("copy");
    let games = Database::open(&path)
        .map_err(io::Error::other)?
        .game_count();
    let parent = crate::open_directory(target.parent().ok_or(io::ErrorKind::InvalidInput)?)?;
    task.begin_publication()?;
    fs::hard_link(&path, &target)?;
    drop(staging);
    parent.sync_all()?;
    Ok(games)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::StagingDirectory;
    use shakmaty::{Chess, Outcome};
    use std::{env, process};
    use zobrist_core::game::GameBuilder;

    #[test]
    fn a_delayed_append_cannot_overwrite_a_completed_append() -> io::Result<()> {
        let root = StagingDirectory::beside(&env::temp_dir().join("append.zobrist"))?;
        let path = root.0.join("games.zobrist");
        DatabaseWriter::create(&path)?.finish()?;
        let source = File::open(&path)?;
        let original = source.metadata()?;
        let pending = GameBuilder::new(Vec::new(), Chess::new()).finish(Outcome::Unknown);
        let prepared = root.0.join("prepared.zobrist");
        let mut writer = DatabaseWriter::create(&prepared)?;
        writer.push(&pending)?;
        writer.finish()?;
        verify_append(&path, &prepared, 1, &pending)?;

        let other = GameBuilder::new(Vec::new(), Chess::new()).finish("1-0".parse().unwrap());
        assert_eq!(append_database_game(&path, &other)?.number, 1);
        let saved = fs::read(&path)?;
        assert!(publish_append(&path, &prepared, &source, &original).is_err());
        assert_eq!(fs::read(&path)?, saved);
        Ok(())
    }

    #[test]
    fn final_check_rejects_a_replacement_with_matching_size_and_times() -> io::Result<()> {
        let root = StagingDirectory::beside(&env::temp_dir().join("append.zobrist"))?;
        let path = root.0.join("games.zobrist");
        let replacement = root.0.join("other.zobrist");
        let create = |target: &Path, result| -> io::Result<()> {
            let mut writer = DatabaseWriter::create(target)?;
            let game = GameBuilder::new(Vec::new(), Chess::new());
            writer.push(&game.finish(result))?;
            writer.finish()
        };
        create(&path, Outcome::Unknown)?;
        let prepared = root.0.join("prepared.zobrist");
        fs::copy(&path, &prepared)?;
        let source = File::open(&path)?;
        let original = source.metadata()?;
        create(&replacement, "1-0".parse().unwrap())?;
        let times = fs::FileTimes::new().set_modified(original.modified()?);
        #[cfg(windows)]
        let times = {
            use std::os::windows::fs::FileTimesExt as _;
            times.set_created(original.created()?)
        };
        File::options()
            .write(true)
            .open(&replacement)?
            .set_times(times)?;
        let external = fs::read(&replacement)?;
        fs::rename(&replacement, &path)?;
        assert_eq!(fs::metadata(&path)?.len(), original.len());
        assert_eq!(fs::metadata(&path)?.modified()?, original.modified()?);
        assert!(publish_append(&path, &prepared, &source, &original).is_err());
        assert_eq!(fs::read(&path)?, external);
        Ok(())
    }

    #[test]
    fn creates_copies_and_merges_without_replacing_inputs() -> io::Result<()> {
        let root = env::temp_dir().join(format!("zobrist-compose-{}", process::id()));
        fs::create_dir(&root)?;
        let empty = root.join("empty.zobrist");
        let pgn = root.join("source.pgn");
        let first = root.join("first.zobrist");
        let second = root.join("copy.zobrist");
        let merged = root.join("merge.zobrist");
        let attempt = root.join("partial.zobrist");
        let write = |sources: &[PathBuf], dest: &Path| {
            let task = PendingWrite::default();
            let result = compose_collection(sources, dest, &task);
            task.finish();
            result
        };
        assert_eq!(write(&[], &empty)?, 0);
        assert_eq!(
            Database::open(&empty)
                .map_err(io::Error::other)?
                .game_count(),
            0
        );
        fs::write(&pgn, "[Event \"A\"]\n\n1. e4 {Keep} (1. d4) *\n")?;
        crate::import_pgn(&pgn, &first, |_| Ok(()))
            .map_err(|error| io::Error::other(format!("{error:?}")))?;
        let original = fs::read(&first)?;
        assert_eq!(write(std::slice::from_ref(&first), &second)?, 1);
        assert_eq!(fs::read(&second)?, original);
        assert_eq!(write(&[first.clone(), empty, second.clone()], &merged)?, 2);
        let mut db = Database::open(&merged).map_err(io::Error::other)?;
        let games = db
            .games()
            .map_err(io::Error::other)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(io::Error::other)?;
        assert_eq!(games.len(), 2);
        for game in games {
            assert_eq!(game.counts().variations, 1);
            assert_eq!(game.counts().comments, 1);
        }
        drop(db);
        assert!(write(&[first.clone(), first.clone()], &attempt).is_err());
        assert!(write(&[first.clone(), pgn.clone()], &attempt).is_err());
        assert!(write(&[pgn], &attempt).is_err());
        assert!(write(&[second], &first).is_err());
        let abandoned = PendingWrite::default();
        abandoned.abandon();
        assert!(compose_collection(&[], &attempt, &abandoned).is_err());
        assert!(!attempt.try_exists()?);
        assert_eq!(fs::read(&first)?, original);
        fs::remove_dir_all(root)
    }
}
