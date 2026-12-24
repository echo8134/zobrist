//! Writes any bytes as a game database of format version 1 again in the current format. The mutator
//! changes one part at a time and then repairs the table and checksums, because the upgrade
//! refuses a file at the first wrong one.
#![no_main]

use std::cell::LazyCell;
use std::fs;
use std::path::{Path, PathBuf};

use libfuzzer_sys::{fuzz_mutator, fuzz_target, fuzzer_mutate};
use zobrist_fuzz::{random, scratch, version_1_file, version_1_parts, within_memory, write};
use zobrist_store::{Database, PendingWrite, upgrade_database};

/// A start for a run without a corpus.
const SOUND: &[u8] = include_bytes!("../../crates/store/tests/fixtures/version-1.zobrist");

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
    let Some([records, ..]) = version_1_parts(bytes) else {
        return;
    };
    let mut database = Database::open(&path).expect("an upgraded database");
    database.verify().expect("sound checksums");
    assert_eq!(database.game_count(), records.len() as u64 / 18);
    let mut games = database.games().expect("its games");
    assert!(games.all(|game| game.is_ok()));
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
    let Some(mut parts) = version_1_parts(&data[..size]).or_else(|| version_1_parts(SOUND)) else {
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
