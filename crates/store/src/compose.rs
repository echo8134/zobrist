//! Write a new collection while leaving the inputs and existing targets alone.
use std::collections::BTreeSet;
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};

use crate::{Database, DatabaseWriter, PendingWrite};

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
    let mut options = File::options();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt as _;
        options.write(true).custom_flags(0x0200_0000);
    }
    let parent = options.open(target.parent().ok_or(io::ErrorKind::InvalidInput)?)?;
    task.begin_publication()?;
    fs::hard_link(&path, &target)?;
    drop(staging);
    parent.sync_all()?;
    Ok(games)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{env, process};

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
