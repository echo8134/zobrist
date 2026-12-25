//! Writes any bytes as a game database of format version 1, 2 or 3 again in the current format. The
//! mutator changes one part at a time and then repairs the table and checksums, because the upgrade
//! refuses a file at the first wrong one.
#![no_main]

use std::cell::LazyCell;
use std::fs;
use std::path::{Path, PathBuf};

use libfuzzer_sys::{fuzz_mutator, fuzz_target, fuzzer_mutate};
use shakmaty::fen::Fen;
use shakmaty::uci::UciMove;
use shakmaty::{CastlingMode, Chess, Color, KnownOutcome, Outcome, PositionError, Role, Square};
use zobrist_core::game::{AnnotationSymbol, Game, GameBuilder, Tag};
use zobrist_fuzz::{
    Collection, mutate_collection, random, scratch, version_1_file, version_1_parts, within_memory,
    write,
};
use zobrist_store::{Database, PendingWrite, upgrade_database};

/// Starts for a run without a corpus.
const VERSION_1: &[u8] = include_bytes!("../../crates/store/tests/fixtures/version-1.zobrist");
const VERSION_2: &[u8] = include_bytes!("../../crates/store/tests/fixtures/version-2.zobrist");
const VERSION_3: &[u8] = include_bytes!("../../crates/store/tests/fixtures/version-3.zobrist");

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
        && earlier.version < 4
        && earlier.indexes.is_empty()
    {
        // The upgrade also refuses a wrong checksum or number of tag values. The file that the
        // collection would write has the right checksums.
        let sound = earlier.values == earlier.stored_values() && earlier.file() == bytes;
        if games.is_some() || sound {
            assert!(games == earlier_games(&earlier));
        }
    }
}

/// All games of version 2 or 3, read here without the store, or nothing if any part is damaged.
fn earlier_games(earlier: &Collection) -> Option<Vec<Game>> {
    let part = |index: usize| -> Vec<u8> {
        let segments = earlier.segments.iter();
        segments
            .flat_map(|(_, parts)| &parts[index])
            .copied()
            .collect()
    };
    let (rows, moves, annotations) = (part(0), part(1), part(2));
    let (rows, moves, annotations) = (&mut &rows[..], &mut &moves[..], &mut &annotations[..]);
    let (names, values) = (texts(&part(3))?, texts(&part(4))?);
    let mut games = Vec::new();
    let mut counts = earlier.segments.iter().map(|(count, _)| *count);
    for _ in 0..counts.try_fold(0, u64::checked_add)? {
        games.push(earlier_game(rows, moves, annotations, &names, &values)?);
    }
    let all_read = rows.is_empty() && moves.is_empty() && annotations.is_empty();
    all_read.then_some(games)
}

fn earlier_game(
    rows: &mut &[u8],
    moves: &mut &[u8],
    annotations: &mut &[u8],
    names: &[String],
    values: &[String],
) -> Option<Game> {
    let flags = *rows.split_off_first()?;
    let (set_up, chess960) = (flags & 4 != 0, flags & 8 != 0);
    if flags >= 32 || chess960 && !set_up {
        return None;
    }
    let mut main_moves = read_number(rows)?;
    let start = if set_up {
        let fen: Fen = text(rows)?.parse().ok()?;
        fen.into_position(CastlingMode::from_chess960(chess960))
            .or_else(PositionError::ignore_too_much_material)
            .or_else(PositionError::ignore_impossible_check)
            .ok()?
    } else {
        Chess::new()
    };
    let mut tags = Vec::new();
    for _ in 0..read_number(rows)? {
        let name = names
            .get(usize::try_from(read_number(rows)?).ok()?)?
            .clone();
        let value = values
            .get(usize::try_from(read_number(rows)?).ok()?)?
            .clone();
        tags.push(Tag { name, value });
    }
    let mut game = GameBuilder::new(tags, start);
    if flags & 16 == 0 {
        for _ in 0..main_moves {
            play(moves, &mut game)?;
        }
    } else {
        // Whether the innermost open variation can end, which takes a move, for each open one.
        let mut open = Vec::new();
        loop {
            match *annotations.split_off_first()? {
                0 if open.is_empty() && main_moves == 0 => break,
                1 if open.is_empty() && main_moves > 0 => {
                    play(moves, &mut game)?;
                    main_moves -= 1;
                }
                2 => {
                    *open.last_mut()? = true;
                    play(annotations, &mut game)?;
                }
                3 => {
                    game.begin_variation().ok()?;
                    open.push(false);
                }
                4 if open.pop()? => game.end_variation(),
                5 => game.movetext_comment(text(annotations)?),
                6 => {
                    let symbol = AnnotationSymbol(*annotations.split_off_first()?);
                    game.annotate(symbol).ok()?;
                }
                _ => return None,
            }
        }
    }
    Some(game.finish(match flags & 3 {
        0 => Outcome::Unknown,
        1 => Outcome::Known(KnownOutcome::Decisive {
            winner: Color::White,
        }),
        2 => Outcome::Known(KnownOutcome::Decisive {
            winner: Color::Black,
        }),
        _ => Outcome::Known(KnownOutcome::Draw),
    }))
}

/// Plays a move of two bytes: its squares and its promotion, or all bits for a null move.
fn play(input: &mut &[u8], game: &mut GameBuilder) -> Option<()> {
    let word = u16::from_le_bytes(input.split_off(..2)?.try_into().ok()?);
    let square = |shift: u32| Square::new(u32::from(word >> shift & 63));
    let coordinates = if word == u16::MAX {
        UciMove::Null
    } else {
        UciMove::Normal {
            from: square(0),
            to: square(6),
            promotion: match word >> 12 {
                0 => None,
                2 => Some(Role::Knight),
                3 => Some(Role::Bishop),
                4 => Some(Role::Rook),
                5 => Some(Role::Queen),
                _ => return None,
            },
        }
    };
    game.play_uci(coordinates).ok()
}

fn read_number(input: &mut &[u8]) -> Option<u64> {
    let mut value = 0;
    for shift in (0..u64::BITS).step_by(7) {
        let byte = *input.split_off_first()?;
        value |= u64::from(byte & 0x7f) << shift;
        if byte < 0x80 {
            return Some(value);
        }
    }
    None
}

fn text(input: &mut &[u8]) -> Option<String> {
    let length = usize::try_from(read_number(input)?).ok()?;
    String::from_utf8(input.split_off(..length)?.to_vec()).ok()
}

fn texts(mut part: &[u8]) -> Option<Vec<String>> {
    let mut texts = Vec::new();
    while !part.is_empty() {
        texts.push(text(&mut part)?);
    }
    Some(texts)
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
    let version = data[..size].get(VERSION_OFFSET).copied();
    if version == Some(3) || random(&mut seed).is_multiple_of(64) {
        return mutate_collection(data, size, max_size, seed, 3, VERSION_3);
    }
    if version == Some(2) || random(&mut seed).is_multiple_of(64) {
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
