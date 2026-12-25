//! Writes any bytes as a game database of format version 1 or 2 again in the current format. The
//! mutator changes one part at a time and then repairs the table and checksums, because the upgrade
//! refuses a file at the first wrong one.
#![no_main]

use std::cell::LazyCell;
use std::fs;
use std::path::{Path, PathBuf};

use libfuzzer_sys::{fuzz_mutator, fuzz_target, fuzzer_mutate};
use zobrist_fuzz::{
    Collection, VERSION, mutate_collection, random, scratch, version_1_file, version_1_parts,
    within_memory, write,
};
use zobrist_store::{Database, PendingWrite, upgrade_database};

/// Starts for a run without a corpus.
const VERSION_1: &[u8] = include_bytes!("../../crates/store/tests/fixtures/version-1.zobrist");
const VERSION_2: &[u8] = include_bytes!("../../crates/store/tests/fixtures/version-2.zobrist");

thread_local! {
    static DIRECTORY: LazyCell<PathBuf> = LazyCell::new(scratch);
}

fn check(bytes: &[u8], directory: &Path) {
    let path = directory.join("games.zobrist");
    write(&path, bytes);
    if upgrade_database(&path, &PendingWrite::default()).is_err() {
        assert!(fs::read(&path).expect("the old file") == bytes);
        return;
    }
    if fs::read(&path).expect("the new file") == bytes {
        // The upgrade leaves a file of the current version alone, even a damaged one.
        return;
    }
    let mut database = Database::open(&path).expect("an upgraded database");
    database.verify().expect("sound checksums");
    let count = database.game_count();
    let games: Result<Vec<_>, _> = database.games().expect("its games").collect();
    let games = games.expect("only sound games");
    assert_eq!(games.len() as u64, count);
    if let Some([records, ..]) = version_1_parts(bytes) {
        assert_eq!(count, records.len() as u64 / 18);
    } else if let Some(mut earlier) = Collection::read(bytes)
        && earlier.version == 2
    {
        // Without its indexes it is a file of the current version, which holds the same games.
        earlier.version = VERSION;
        earlier.indexes.clear();
        write(&path, &earlier.file());
        let mut database = Database::open(&path).expect("the games of the earlier version");
        let kept = database.games().expect("its games");
        assert!(kept.map(|game| game.expect("a sound game")).eq(games));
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
    if data[..size].get(8) == Some(&2) || random(&mut seed).is_multiple_of(64) {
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
