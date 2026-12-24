//! Create collections and append games through staged writes.
use std::collections::{BTreeSet, HashSet};
use std::fs::{self, File};
use std::io::{self, Read, Seek as _, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use zobrist_core::game::Game;
use zobrist_core::pgn::Entry;

use crate::codec::Location;
use crate::in_place::append_in_place;
use crate::{Database, DatabaseWriter, PendingWrite, PgnBatch, position_index_path};

impl Database {
    /// Volume and file number of the snapshot, even after its path has been reused.
    pub fn file_identity(&self) -> io::Result<[u64; 2]> {
        file_identity(&self.file)
    }
}

#[cfg(windows)]
pub(super) fn file_identity(file: &File) -> io::Result<[u64; 2]> {
    let info = winapi_util::file::information(file)?;
    Ok([info.volume_serial_number(), info.file_index()])
}

#[cfg(unix)]
pub(super) fn file_identity(file: &File) -> io::Result<[u64; 2]> {
    use std::os::unix::fs::MetadataExt as _;
    let info = file.metadata()?;
    Ok([info.dev(), info.ino()])
}

/// A published append. A directory sync warning must never prompt a second append.
#[derive(Debug)]
pub struct AppendedGame {
    /// One-based number of the new game.
    pub number: u64,
    /// The identity of the file that holds the game, which stays the same after an append in place.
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
    if let Some(identity) = original_file
        && identity == file_identity(&File::open(&path)?)?
    {
        return Err(io::Error::other(
            "Choose a different database to keep the source unchanged.",
        ));
    }
    if let Some(added) = append_in_place(&path, game)? {
        return Ok(added);
    }
    let (parent, source, original) = open_for_append(&path)?;
    let mut earlier = Database::from_file(source.try_clone()?).map_err(io::Error::other)?;
    let task = PendingWrite::default();
    // An index that fits these games was written from a replay of them all.
    if !matches!(
        earlier.use_position_index(&position_index_path(&path)),
        Ok(true)
    ) {
        earlier.replay(&task, |_| None::<()>)?;
    }
    let mut writer = DatabaseWriter::stage_after(earlier.clone(), &path, &task, |text| {
        let mut tags = game.tags().iter();
        tags.any(|tag| tag.name == text || tag.value == text)
    })?;
    writer.push(game)?;
    let prepared = writer.prepare_segment(&task)?;
    fs::set_permissions(&prepared, original.permissions())?;

    let file_identity = verify_append(&earlier, &prepared, 1, |added| added == game)?;
    publish_append(&path, &prepared, &source, &original)?;
    drop(writer);
    Ok(AppendedGame {
        number: earlier.game_count() + 1,
        file_identity,
        sync_error: parent.sync_all().err(),
    })
}

/// The directory, the open file and the metadata that a replacement is checked against.
fn open_for_append(path: &Path) -> io::Result<(File, File, fs::Metadata)> {
    if !fs::symlink_metadata(path)?.is_file() {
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
    let source = options.open(path)?;
    let original = source.metadata()?;
    if original.permissions().readonly() {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok((parent, source, original))
}

/// Checks that the prepared file holds the games of the `earlier` collection unchanged and in
/// place, followed by `added` games that `expected` accepts in order.
fn verify_append(
    earlier: &Database,
    prepared: &Path,
    added: u64,
    mut expected: impl FnMut(&Game) -> bool,
) -> io::Result<[u64; 2]> {
    let unexpected = |problem: &str| io::Error::new(io::ErrorKind::InvalidData, problem);
    let result = Database::open(prepared).map_err(io::Error::other)?;
    let identity = result.file_identity()?;
    for (number, part) in earlier.parts.into_iter().enumerate() {
        if !result.starts_with(number, part)? {
            return Err(unexpected(
                "The existing games did not read back unchanged.",
            ));
        }
    }
    let first = earlier.game_count();
    let mut written = 0;
    for game in result
        .games_from(first, Location::after(earlier))
        .map_err(io::Error::other)?
    {
        written += 1;
        if !expected(&game.map_err(io::Error::other)?) {
            return Err(unexpected("The new game did not read back unchanged."));
        }
    }
    if written != added {
        return Err(unexpected("The new game did not read back unchanged."));
    }
    Ok(identity)
}

/// What a batch added to a native collection.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct AddedGames {
    /// Games appended after the games the collection already had.
    pub added: u64,
    /// Games whose key the collection or an earlier game of the batch already had.
    pub skipped: u64,
    /// Games that could not be read completely.
    pub left_out: u64,
}

impl PgnBatch {
    /// Adds the new games of the batch to a native collection in one staged write.
    /// `key` names a game. A game of the batch is skipped when the collection or an earlier
    /// game of the batch has its key, and left out when it cannot be read completely.
    /// The target must have the expected file identity, or be absent for a new collection.
    /// The owner records the prepared file's identity before it becomes visible. Without
    /// a new game nothing is published and the identity stays unchanged.
    pub fn add_new_to_database(
        mut self,
        target: &Path,
        expected: Option<[u64; 2]>,
        key: impl Fn(&Game) -> Option<String> + Sync,
        remember: impl FnOnce(&Path) -> io::Result<()>,
    ) -> io::Result<AddedGames> {
        let games = self.games.ok_or_else(crate::pgn_file::failed_write)?;
        let mut report = AddedGames::default();
        if games == 0 {
            return Ok(report);
        }
        let task = Arc::clone(&self.write);
        task.check()?;
        let path = std::path::absolute(target)?;
        let mut seen = HashSet::new();
        let (mut writer, original) = if let Some(identity) = expected {
            let (parent, source, metadata) = open_for_append(&path)?;
            if file_identity(&source)? != identity {
                return Err(changed_collection());
            }
            let mut earlier = Database::from_file(source.try_clone()?).map_err(io::Error::other)?;
            seen.extend(earlier.replay(&task, &key)?);
            // The writer keeps its own dictionary, so forget the one that the games needed.
            earlier.indexes = Arc::default();
            let writer = DatabaseWriter::stage_after(earlier.clone(), &path, &task, |_| true)?;
            (writer, Some((parent, source, metadata, earlier)))
        } else {
            (DatabaseWriter::create_for_task(&path, &task)?, None)
        };

        let mut added = Vec::new();
        let mut read = 0;
        self.file.rewind()?;
        crate::read_pgn_entries(
            &self.file,
            |error| error,
            |entry| {
                task.check()?;
                let Entry::Game { game, problem, .. } = entry else {
                    return Ok(());
                };
                read += 1;
                if problem.is_some() {
                    report.left_out += 1;
                    return Ok(());
                }
                let name = key(&game).ok_or_else(|| {
                    io::Error::new(
                        io::ErrorKind::InvalidData,
                        "A downloaded game does not say which game it is.",
                    )
                })?;
                if seen.insert(name.clone()) {
                    writer.push(&game)?;
                    added.push(name);
                } else {
                    report.skipped += 1;
                }
                Ok(())
            },
        )?;
        if read != games {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "The downloaded games could not be read back one by one.",
            ));
        }
        report.added = added.len() as u64;
        if added.is_empty() {
            return Ok(report);
        }
        let prepared = writer.prepare_segment(&task)?;
        let Some((parent, source, metadata, earlier)) = original else {
            let parent = crate::open_directory(path.parent().ok_or(io::ErrorKind::InvalidInput)?)?;
            task.begin_publication()?;
            remember(&prepared)?;
            fs::hard_link(prepared, path)?;
            drop(writer);
            parent.sync_all()?;
            return Ok(report);
        };
        fs::set_permissions(&prepared, metadata.permissions())?;
        let mut names = added.iter();
        verify_append(&earlier, &prepared, report.added, |game| {
            key(game).as_ref() == names.next()
        })?;
        task.begin_publication()?;
        remember(&prepared)?;
        publish_append(&path, &prepared, &source, &metadata)?;
        drop(writer);
        parent.sync_all()?;
        Ok(report)
    }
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

pub(super) fn changed_collection() -> io::Error {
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
        verify_append(&Database::open(&path).unwrap(), &prepared, 1, |game| {
            game == &pending
        })?;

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
    fn a_batch_adds_only_the_games_whose_key_the_collection_does_not_hold() -> io::Result<()> {
        let root = StagingDirectory::beside(&env::temp_dir().join("batch.zobrist"))?;
        let path = root.0.join("Lichess Rook.zobrist");
        let identity = || file_identity(&File::open(&path)?).map(Some);
        let key = |game: &Game| game.tag("GameId").map(str::to_owned);
        let record =
            |id: &str, moves: &str| format!("[GameId \"{id}\"]\n[Result \"1-0\"]\n\n{moves} 1-0\n");
        let add = |games: &[(&str, &str)], create: bool| {
            let mut batch = PgnBatch::new()?;
            for (id, moves) in games {
                batch.push(&record(id, moves))?;
            }
            batch.add_new_to_database(&path, if create { None } else { identity()? }, key, |_| {
                Ok(())
            })
        };
        let keys = || -> io::Result<Vec<String>> {
            let mut database = Database::open(&path).map_err(io::Error::other)?;
            database
                .games()
                .map_err(io::Error::other)?
                .map(|game| Ok(key(&game.map_err(io::Error::other)?).unwrap_or_default()))
                .collect()
        };

        assert_eq!(
            PgnBatch::new()?.add_new_to_database(&path, None, key, |_| Ok(()))?,
            AddedGames::default()
        );
        assert!(!path.try_exists()?);
        // The same moves under two keys are two games. A key is case-sensitive.
        let first = [
            ("AbCd1234", "1. e4 {Keep} (1. d4) e5"),
            ("abcd1234", "1. e4 e5"),
            ("AbCd1234", "1. e4 {Keep} (1. d4) e5"),
            ("Zz99yy88", "1. e4 e5"),
        ];
        assert_eq!(
            add(&first, true)?,
            AddedGames {
                added: 3,
                skipped: 1,
                left_out: 0
            }
        );
        assert_eq!(keys()?, ["AbCd1234", "abcd1234", "Zz99yy88"]);
        assert_eq!(
            add(&[("Qq11ww22", "1. c4")], true).unwrap_err().kind(),
            io::ErrorKind::AlreadyExists
        );

        let saved = fs::read(&path)?;
        assert_eq!(
            add(&first, false)?,
            AddedGames {
                added: 0,
                skipped: 4,
                left_out: 0
            }
        );
        let write = Arc::new(PendingWrite::default());
        let mut abandoned = PgnBatch::for_task(&write)?;
        abandoned.push(&record("Qq11ww22", "1. c4"))?;
        write.abandon();
        assert_eq!(
            abandoned
                .add_new_to_database(&path, identity()?, key, |_| Ok(()))
                .unwrap_err()
                .kind(),
            io::ErrorKind::Interrupted
        );
        assert_eq!(fs::read(&path)?, saved);

        let mut overlap = PgnBatch::new()?;
        overlap.push(&record("Zz99yy88", "1. e4 e5"))?;
        overlap.push(
            "[GameId \"Va11rr22\"]\n[Variant \"Antichess\"]\n[Result \"1-0\"]\n\n1. Ke3 1-0\n",
        )?;
        overlap.push(&record("Nn55mm66", "1. Nf3"))?;
        assert_eq!(
            overlap.add_new_to_database(&path, identity()?, key, |_| Ok(()))?,
            AddedGames {
                added: 1,
                skipped: 1,
                left_out: 1
            }
        );
        assert_eq!(keys()?, ["AbCd1234", "abcd1234", "Zz99yy88", "Nn55mm66"]);
        let mut database = Database::open(&path).map_err(io::Error::other)?;
        let kept = database
            .games()
            .map_err(io::Error::other)?
            .next()
            .transpose()
            .map_err(io::Error::other)?
            .unwrap();
        assert_eq!(kept.counts().comments, 1);
        assert_eq!(kept.counts().variations, 1);
        Ok(())
    }

    #[test]
    fn a_batch_gives_the_same_file_as_writing_all_games_at_once() -> io::Result<()> {
        const GAMES: [&str; 5] = [
            "[White \"Ada\"]\n[Black \"Bo\"]\n[Result \"1-0\"]\n\n1. e4 e5 1-0\n",
            "[White \"Bo\"]\n[Black \"Ada\"]\n[Result \"0-1\"]\n\n{Start} 1. d4 $1 (1. c4 c5) d5 0-1\n",
            "[White \"Cy\"]\n[Round \"Ada\"]\n[Result \"0-1\"]\n\n0-1\n",
            "[FEN \"4k3/8/8/8/8/8/8/4K2R w K - 0 1\"]\n[White \"New\"]\n[Result \"1-0\"]\n\n1. O-O 1-0\n",
            "[Round \"New\"]\n[Black \"Cy\"]\n[Result \"1/2-1/2\"]\n\n1. e4 {Last} 1/2-1/2\n",
        ];
        let root = StagingDirectory::beside(&env::temp_dir().join("batch.zobrist"))?;
        let add = |path: &Path, games: &[&str], identity| {
            let mut batch = PgnBatch::new()?;
            for game in games {
                batch.push(game)?;
            }
            let key = |game: &Game| Some(format!("{:?}", game.tags()));
            batch.add_new_to_database(path, identity, key, |_| Ok(()))
        };
        let whole = root.0.join("whole.zobrist");
        assert_eq!(add(&whole, &GAMES, None)?.added, 5);
        for first in 1..5 {
            let path = root.0.join(format!("{first}.zobrist"));
            add(&path, &GAMES[..first], None)?;
            let identity = file_identity(&File::open(&path)?)?;
            let added = add(&path, &GAMES, Some(identity))?;
            assert_eq!(
                (added.added, added.skipped),
                (5 - first as u64, first as u64)
            );
            assert!(fs::read(&path)? == fs::read(&whole)?);
        }
        Ok(())
    }

    #[test]
    fn a_batch_does_not_publish_when_the_game_or_collection_cannot_be_identified() -> io::Result<()>
    {
        let root = StagingDirectory::beside(&env::temp_dir().join("batch.zobrist"))?;
        let path = root.0.join("Lichess Rook.zobrist");
        let key = |game: &Game| game.tag("GameId").map(str::to_owned);
        let batch = || -> io::Result<PgnBatch> {
            let mut games = PgnBatch::new()?;
            games.push("[GameId \"Qq11ww22\"]\n[Result \"1-0\"]\n\n1. c4 1-0\n")?;
            Ok(games)
        };
        let refuse = |_: &Path| Err(io::Error::other("Could not save the collection identity."));
        assert_eq!(
            batch()?
                .add_new_to_database(&path, None, key, refuse)
                .unwrap_err()
                .to_string(),
            "Could not save the collection identity."
        );
        assert!(!path.try_exists()?);
        compose_collection(&[], &path, &PendingWrite::default())?;
        let saved = fs::read(&path)?;
        let identity = file_identity(&File::open(&path)?)?;
        let mut unnamed = PgnBatch::new()?;
        unnamed.push("[Result \"1-0\"]\n\n1. c4 1-0\n")?;
        assert_eq!(
            unnamed
                .add_new_to_database(&path, Some(identity), key, |_| Ok(()))
                .unwrap_err()
                .to_string(),
            "A downloaded game does not say which game it is."
        );
        let other = [identity[0], identity[1] ^ 1];
        assert_eq!(
            batch()?
                .add_new_to_database(&path, Some(other), key, |_| Ok(()))
                .unwrap_err()
                .to_string(),
            "The collection changed while the game was being saved. Please retry."
        );
        assert_eq!(
            batch()?
                .add_new_to_database(&path, Some(identity), key, refuse)
                .unwrap_err()
                .to_string(),
            "Could not save the collection identity."
        );
        assert_eq!(fs::read(&path)?, saved);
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
