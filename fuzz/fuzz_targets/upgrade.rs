//! Writes any bytes as a game database of format version 1, 2 or 3 again in the current format. The
//! mutator changes one part at a time and then repairs the table and checksums, because the upgrade
//! refuses a file at the first wrong one.
#![no_main]

use std::cell::LazyCell;
use std::fs;
use std::path::{Path, PathBuf};

use libfuzzer_sys::{fuzz_mutator, fuzz_target, fuzzer_mutate};
use zobrist_core::game::Game;
use zobrist_fuzz::{
    Collection, mutate_collection, random, scratch, version_1_file, version_1_parts, within_memory,
    write,
};
use zobrist_store::{Database, PendingWrite, upgrade_database};

/// Starts for a run without a corpus.
const VERSION_1: &[u8] = include_bytes!("../../crates/store/tests/fixtures/version-1.zobrist");
const VERSION_2: &[u8] = include_bytes!("../../crates/store/tests/fixtures/version-2.zobrist");

const VERSION_OFFSET: usize = 8;

thread_local! {
    static DIRECTORY: LazyCell<PathBuf> = LazyCell::new(scratch);
}

/// All games of a database, or nothing if any part of it is damaged.
fn sound_games(path: &Path) -> Option<Vec<Game>> {
    let mut database = Database::open(path).ok()?;
    database.verify().ok()?;
    let count = database.game_count();
    let games: Vec<_> = database.games().ok()?.collect::<Result<_, _>>().ok()?;
    (games.len() as u64 == count).then_some(games)
}

fn check(bytes: &[u8], directory: &Path) {
    let path = directory.join("games.zobrist");
    write(&path, bytes);
    let result = upgrade_database(&path, &PendingWrite::default());
    let upgraded = fs::read(&path).expect("the file");
    // The upgrade leaves a file of the current version alone, even a damaged one.
    let changed = upgraded != bytes;
    assert!(result.is_ok() || !changed);
    let games = changed.then(|| sound_games(&path).expect("an upgraded database"));
    if let Some([records, ..]) = version_1_parts(bytes) {
        assert!(games.is_none_or(|games| games.len() == records.len() / 18));
    } else if let Some(earlier) = Collection::read(bytes)
        && earlier.version == 2
        && earlier.indexes.is_empty()
    {
        if let Some(games) = &games {
            let counts = earlier.segments.iter().map(|(count, _)| count);
            assert_eq!(games.len() as u64, counts.sum::<u64>());
        }
        // Without indexes nothing but the number tells this version from version 3.
        let mut next = bytes.to_vec();
        next[VERSION_OFFSET] = 3;
        write(&path, &next);
        let upgraded = upgrade_database(&path, &PendingWrite::default()).is_ok();
        assert!(games == upgraded.then(|| sound_games(&path).expect("an upgraded database")));
    }
}

fuzz_target!(|bytes: &[u8]| {
    DIRECTORY.with(|directory| {
        within_memory(bytes.len(), 64 << 20, 4096, || check(bytes, directory));
    });
});

fuzz_mutator!(|data: &mut [u8], size: usize, max_size: usize, seed: u32| {
    let mut seed = seed | 1;
    if random(&mut seed).is_multiple_of(32) {
        return fuzzer_mutate(data, size, max_size);
    }
    if data[..size].get(VERSION_OFFSET) == Some(&2) || random(&mut seed).is_multiple_of(64) {
        return mutate_collection(data, size, max_size, seed, 2, VERSION_2);
    }
    let Some(mut parts) = version_1_parts(&data[..size]).or_else(|| version_1_parts(VERSION_1))
    else {
        return size;
    };
    let used = version_1_file(&parts).len();
    let part = &mut parts[random(&mut seed) % 7];
    let length = part.len();
    let room = (max_size.saturating_sub(used) + length).max(1);
    part.resize(room, 0);
    let length = fuzzer_mutate(part, length, room);
    part.truncate(length);
    let file = version_1_file(&parts);
    if file.len() > max_size {
        return size;
    }
    data[..file.len()].copy_from_slice(&file);
    file.len()
});
