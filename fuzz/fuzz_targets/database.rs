//! Opens any bytes as a game database, reads it in every way that the product does, and writes
//! what it holds to a new database. The mutator changes one part of the file at a time and then
//! repairs its table and checksums, because the reader refuses a file at the first wrong one.
#![no_main]

use std::cell::LazyCell;
use std::fmt::Debug;
use std::fs;
use std::num::NonZeroUsize;
use std::path::{Path, PathBuf};

use libfuzzer_sys::{fuzz_mutator, fuzz_target, fuzzer_mutate};
use shakmaty::{Chess, Outcome};
use zobrist_core::game::{Game, GameBuilder, Tag};
use zobrist_fuzz::{database_file, database_parts, random, scratch, within_memory, write};
use zobrist_store::{
    Database, DatabaseWriter, GameColumn, GameQuery, PendingWrite, append_database_game,
    position_index_path,
};

/// A start for a run without a corpus.
const SOUND: &[u8] = include_bytes!("../../crates/store/tests/fixtures/clean.zobrist");

thread_local! {
    static DIRECTORY: LazyCell<PathBuf> = LazyCell::new(scratch);
}

/// Positions to look for: the usual start, and those of the first game around its fourth move.
fn targets(games: &[Game]) -> Vec<Chess> {
    let mut targets = vec![Chess::new()];
    for game in games.iter().take(2) {
        targets.push(game.start_position().clone());
        targets.extend(
            game.steps()
                .skip(3)
                .take(2)
                .map(|step| step.position_after()),
        );
    }
    targets
}

fn answers(database: &Database, targets: &[Chess]) -> impl Debug + PartialEq + use<> {
    let years = 1990..=2024;
    let mut answers = Vec::new();
    for target in targets {
        for page in [NonZeroUsize::MIN, NonZeroUsize::MAX] {
            for years in [None, Some(&years)] {
                for san in [None, Some("e4")] {
                    let sources = std::slice::from_ref(database);
                    let answer = Database::compare_position_filtered(
                        sources, target, None, san, page, years,
                    );
                    answers.push(answer.ok().map(|answer| format!("{answer:?}")));
                }
            }
        }
    }
    answers
}

/// A game with a tag that most collections hold already, and one that none of them does.
fn pending() -> Game {
    let tags = [("White", "Alpha"), ("Note", "Added by the fuzzer")];
    let tags = tags.map(|(name, value)| Tag {
        name: name.to_owned(),
        value: value.to_owned(),
    });
    let mut game = GameBuilder::new(tags.into(), Chess::new());
    game.comment("Before".to_owned());
    game.play_uci("e2e4".parse().expect("a move"))
        .expect("a legal move");
    game.finish(Outcome::Unknown)
}

fn check(bytes: &[u8], directory: &Path) {
    let path = directory.join("games.zobrist");
    let index = position_index_path(&path);
    fs::remove_file(&index).ok();
    write(&path, bytes);
    let Ok(mut database) = Database::open(&path) else {
        return;
    };
    let first_page = Some(NonZeroUsize::MIN);
    let sorted = GameQuery {
        player: Some("a".to_owned()),
        sort: GameColumn::White,
        descending: true,
        ..GameQuery::default()
    };
    let listed = database.query(&GameQuery::default(), first_page).is_ok();
    let sorted_rows = database.query(&sorted, None);
    assert_eq!(sorted_rows.is_ok(), listed);

    let mut games = Vec::new();
    let whole = database
        .games()
        .is_ok_and(|mut stored| stored.all(|game| game.map(|game| games.push(game)).is_ok()));
    let targets = targets(&games);
    let scanned = answers(&database, &targets);
    std::hint::black_box(database.repertoire_lines(&targets).is_ok());
    if let Ok(prepared) = Database::open_for_position_search(&path)
        && whole
    {
        assert_eq!(answers(&prepared, &targets), scanned);
    }
    let pending = pending();
    let appended = append_database_game(&path, &pending);
    assert_eq!(appended.is_ok(), whole);
    if !whole {
        assert!(fs::read(&path).expect("the collection") == bytes);
        return;
    }
    assert!(listed);
    let longer = Database::open(&path).expect("the longer collection");
    assert_eq!(longer.game_count(), games.len() as u64 + 1);

    database
        .write_position_index(&index, &PendingWrite::default())
        .expect("a whole collection can be indexed");
    assert!(
        database
            .use_position_index(&index)
            .expect("the index can be read")
    );
    assert_eq!(answers(&database, &targets), scanned);
    let again = database
        .query(&sorted, None)
        .expect("rows of a whole collection");
    assert_eq!(
        format!("{again:?}"),
        format!("{:?}", sorted_rows.expect("listed"))
    );

    let copy = directory.join("copy.zobrist");
    fs::remove_file(&copy).ok();
    let mut writer = DatabaseWriter::create(&copy).expect("a new database");
    for game in &games {
        writer
            .push(game)
            .expect("a game that was read can be written");
    }
    writer.finish().expect("the copy can be finished");
    let mut copy = Database::open(&copy).expect("the copy can be opened");
    let copied: Result<Vec<_>, _> = copy.games().expect("the copy can be read").collect();
    assert_eq!(copied.expect("every copied game can be read"), games);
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
    let Some(mut parts) = database_parts(&data[..size]).or_else(|| database_parts(SOUND)) else {
        return size;
    };
    let part = &mut parts[random(&mut seed) % 7];
    let length = part.len();
    let room = max_size.saturating_sub(size.max(SOUND.len())) + length;
    part.resize(room.max(1), 0);
    let length = fuzzer_mutate(part, length, room.max(1));
    part.truncate(length);
    let file = database_file(&parts);
    if file.len() > max_size {
        return size;
    }
    data[..file.len()].copy_from_slice(&file);
    file.len()
});
