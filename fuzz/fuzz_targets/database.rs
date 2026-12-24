//! Opens any bytes as a game database, reads it in every way that the product does, and writes
//! what it holds to a new database. The mutator changes one part of one segment at a time and then
//! repairs the table and checksums, because the reader refuses a file at the first wrong one.
#![no_main]

use std::cell::LazyCell;
use std::fmt::Debug;
use std::fs;
use std::num::{NonZeroU64, NonZeroUsize};
use std::path::{Path, PathBuf};
use std::slice;

use libfuzzer_sys::{fuzz_mutator, fuzz_target, fuzzer_mutate};
use shakmaty::{Chess, Outcome};
use zobrist_core::game::{Game, GameBuilder, Move, Tag};
use zobrist_fuzz::{
    count_values, database_file, database_segments, random, scratch, within_memory, write,
};
use zobrist_store::{
    Database, DatabaseWriter, GameColumn, GameQuery, PendingWrite, PgnBatch, append_database_game,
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

fn answers(sources: &[Database], targets: &[Chess]) -> impl Debug + PartialEq + use<> {
    let years = 1990..=2024;
    let mut answers = Vec::new();
    for target in targets {
        for page in [NonZeroUsize::MIN, NonZeroUsize::MAX] {
            for years in [None, Some(&years)] {
                for san in [None, Some("e4")] {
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

/// Finds games by number, which skips those before them, and checks them against a full reading.
fn check_numbers(database: &mut Database, games: &[Game], whole: bool) {
    for (number, game) in (1..).zip(games) {
        let number = NonZeroU64::new(number).expect("games count from one");
        let found = database.game(number).expect("a game that was read before");
        assert_eq!(found.as_ref(), Some(game));
    }
    let next = NonZeroU64::new(games.len() as u64 + 1).expect("games count from one");
    let beyond = database.game(next);
    assert!(if whole {
        matches!(beyond, Ok(None))
    } else {
        !matches!(beyond, Ok(Some(_)))
    });
}

/// Two collections with the same games, which a search has to recognize as copies.
fn open_twice(path: &Path) -> [Database; 2] {
    [(); 2].map(|()| Database::open(path).expect("a file that was opened before"))
}

fn read_all(path: &Path) -> Vec<Game> {
    let mut database = Database::open(path).expect("a database");
    let games: Result<Vec<_>, _> = database.games().expect("its games").collect();
    games.expect("every game can be read")
}

/// Adds one game to the collection in both ways that the product has.
fn check_additions(path: &Path, bytes: &[u8], games: &[Game]) {
    let mut longer = games.to_vec();
    longer.push(pending());
    append_database_game(path, &pending()).expect("a whole collection takes a game");
    assert_eq!(read_all(path), longer);

    write(path, bytes);
    let collection = Database::open(path).expect("a whole collection");
    let identity = collection.file_identity().expect("the identity of a file");
    let mut batch = PgnBatch::new().expect("a batch");
    batch.push_game(&pending()).expect("a sound game");
    let key = |game: &Game| game.tag("Note").map(str::to_owned);
    if games.iter().any(|game| key(game) == key(&pending())) {
        longer.pop();
    }
    batch
        .add_new_to_database(path, Some(identity), key, |_| Ok(()))
        .expect("a whole collection takes a batch");
    assert_eq!(read_all(path), longer);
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
    let scanned = answers(slice::from_ref(&database), &targets);
    let together = answers(&open_twice(&path), &targets);
    check_numbers(&mut database, &games, whole);
    let line: Vec<_> = games
        .iter()
        .take(2)
        .flat_map(|game| game.steps().take(8))
        .filter_map(|step| match step.node().played() {
            Move::Legal(played) => Some((step.position_before().clone(), played)),
            Move::Null => None,
        })
        .collect();
    let counts = database.reference_counts(&line);
    assert!(counts.is_ok() || !whole);
    if let Ok(prepared) = Database::open_for_position_search(&path)
        && whole
    {
        assert_eq!(answers(slice::from_ref(&prepared), &targets), scanned);
    }
    if !whole {
        assert!(append_database_game(&path, &pending()).is_err());
        assert!(fs::read(&path).expect("the collection") == bytes);
        return;
    }
    assert!(listed);
    check_additions(&path, bytes, &games);

    database
        .write_position_index(&index, &PendingWrite::default())
        .expect("a whole collection can be indexed");
    assert!(
        database
            .use_position_index(&index)
            .expect("the index can be read")
    );
    assert_eq!(answers(slice::from_ref(&database), &targets), scanned);
    write(&path, bytes);
    let mut pair = open_twice(&path);
    assert!(
        pair[0]
            .use_position_index(&index)
            .expect("the index can be read")
    );
    assert_eq!(answers(&pair, &targets), together);
    let indexed = pair[0].reference_counts(&line);
    assert_eq!(
        indexed.expect("counts of a whole collection"),
        counts.expect("counts of a whole collection")
    );
    check_numbers(&mut database, &games, whole);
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
    assert_eq!(read_all(&copy), games);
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
    let Some(mut segments) = database_segments(&data[..size]).or_else(|| database_segments(SOUND))
    else {
        return size;
    };
    if random(&mut seed).is_multiple_of(8) {
        // The same games again, with the tag values that the file has already.
        let mut again = segments[random(&mut seed) % segments.len()].clone();
        again[4].clear();
        segments.push(again);
    } else if segments.len() > 1 && random(&mut seed).is_multiple_of(8) {
        segments.pop();
    }
    let used = database_file(&segments, 0).len();
    let chosen = random(&mut seed) % segments.len();
    let part = &mut segments[chosen][random(&mut seed) % 7];
    let length = part.len();
    let room = max_size.saturating_sub(used) + length;
    part.resize(room.max(1), 0);
    let length = fuzzer_mutate(part, length, room.max(1));
    part.truncate(length);
    let mut values = count_values(&segments);
    if random(&mut seed).is_multiple_of(16) {
        values = values
            .wrapping_add(random(&mut seed) as u64 % 5)
            .wrapping_sub(2);
    }
    let file = database_file(&segments, values);
    if file.len() > max_size {
        return size;
    }
    data[..file.len()].copy_from_slice(&file);
    file.len()
});
