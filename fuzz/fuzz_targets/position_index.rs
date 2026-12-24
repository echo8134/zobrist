//! Searches a sound collection through any bytes as its position index. The mutator repairs the
//! checksums, so an index can name wrong games or places. A search may then fail or answer
//! wrongly, but it has to come back.
#![no_main]

use std::cell::LazyCell;
use std::fs;
use std::num::{NonZeroU64, NonZeroUsize};
use std::path::PathBuf;

use libfuzzer_sys::{fuzz_mutator, fuzz_target, fuzzer_mutate};
use shakmaty::{Chess, Move, Position as _};
use zobrist_core::pgn::{self, Entry};
use zobrist_fuzz::{random, scratch, seal_index, within_memory, write};
use zobrist_store::{
    Database, DatabaseWriter, GameColumn, GameQuery, OpenError, PendingWrite, position_index_path,
};

/// Enough games for lists of common positions, and a few of their own.
const GAMES: &[u8] = include_bytes!("../../demo/reference.pgn");

struct Collection {
    path: PathBuf,
    twin: Database,
    /// Sound indexes of the whole collection and of its first games.
    indexes: [Vec<u8>; 2],
    targets: Vec<Chess>,
    /// The first legal move of each target.
    moves: Vec<(Chess, Move)>,
}

thread_local! {
    static COLLECTION: LazyCell<Collection> = LazyCell::new(collection);
}

fn collection() -> Collection {
    let mut games = Vec::new();
    pgn::read_games(GAMES, |entry| {
        if let Entry::Game { game, .. } = entry {
            games.push(*game);
        }
    })
    .expect("sound games");
    let path = scratch().join("indexed.zobrist");
    let index = position_index_path(&path);
    let indexes = [&games[..games.len() - 4], &games].map(|games| {
        fs::remove_file(&path).ok();
        let mut writer = DatabaseWriter::create(&path).expect("a new database");
        for game in games {
            writer.push(game).expect("a sound game");
        }
        writer.finish().expect("a finished database");
        Database::open(&path)
            .expect("a sound database")
            .write_position_index(&index, &PendingWrite::default())
            .expect("a sound index");
        fs::read(&index).expect("the new index")
    });
    let mut targets = vec![Chess::new()];
    for number in [0, 17, games.len() - 1] {
        targets.extend(
            games[number]
                .steps()
                .skip(3)
                .step_by(17)
                .take(2)
                .map(|step| step.position_after()),
        );
    }
    Collection {
        twin: Database::open(&path).expect("a sound database"),
        path,
        indexes,
        moves: targets
            .iter()
            .filter_map(|target| Some((target.clone(), *target.legal_moves().first()?)))
            .collect(),
        targets,
    }
}

fn check(bytes: &[u8], collection: &Collection) {
    let index = position_index_path(&collection.path);
    write(&index, bytes);
    let mut database = Database::open(&collection.path).expect("a sound database");
    if !database
        .use_position_index(&index)
        .expect("a readable file")
    {
        return;
    }
    let page = NonZeroUsize::MIN;
    let sorted = GameQuery {
        player: Some("a".to_owned()),
        sort: GameColumn::Date,
        ..GameQuery::default()
    };
    for query in [GameQuery::default(), sorted] {
        let rows = database.query(&query, Some(page));
        assert!(matches!(rows, Ok(_) | Err(OpenError::Damaged)));
    }
    for number in [1, 30, 41] {
        let number = NonZeroU64::new(number).expect("games count from one");
        let game = database.game(number);
        assert!(matches!(game, Ok(_) | Err(OpenError::Damaged)));
    }
    let counts = database.reference_counts(&collection.moves);
    assert!(matches!(counts, Ok(_) | Err(OpenError::Damaged)));
    // The second collection has the same games and no index.
    let pair = [database, collection.twin.clone()];
    for target in &collection.targets {
        for years in [None, Some(&(1990..=2024))] {
            for san in [None, Some("e4")] {
                for sources in [&pair[..1], &pair] {
                    let answer = Database::compare_position_filtered(
                        sources, target, None, san, page, years,
                    );
                    assert!(matches!(answer, Ok(_) | Err(OpenError::Damaged)));
                }
            }
        }
    }
}

fuzz_target!(|bytes: &[u8]| {
    COLLECTION.with(|collection| {
        within_memory(bytes.len(), 64 << 20, 256, || check(bytes, collection));
    });
});

// Changing bytes in place keeps the directories in step with the regions that they point to.
fuzz_mutator!(|data: &mut [u8], size: usize, max_size: usize, seed: u32| {
    let mut seed = seed | 1;
    if random(&mut seed).is_multiple_of(64) {
        return fuzzer_mutate(data, size, max_size);
    }
    let size = COLLECTION.with(|collection| {
        let index = &collection.indexes[random(&mut seed) % 2];
        if size < index.len() / 2 && index.len() <= max_size {
            data[..index.len()].copy_from_slice(index);
            return index.len();
        }
        size
    });
    if size < 64 {
        return size;
    }
    for _ in 0..1 + random(&mut seed) % 3 {
        let length = 1 + random(&mut seed) % 32;
        let start = random(&mut seed) % (size - length);
        fuzzer_mutate(&mut data[start..start + length], length, length);
    }
    seal_index(&mut data[..size]);
    size
});
