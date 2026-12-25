//! Adds, replaces and deletes a game in a file of any bytes. A change that the store accepts must
//! leave every other game as it was, and a change that it refuses must leave the file as it was.
#![no_main]

use std::cell::LazyCell;
use std::fs;
use std::num::NonZeroU64;
use std::path::{Path, PathBuf};

use libfuzzer_sys::fuzz_target;
use zobrist_core::game::{Game, GameBuilder, Outcome, Tag};
use zobrist_core::pgn::{self, Entry, Reason};
use zobrist_core::rules::ChessPosition;
use zobrist_fuzz::{scratch, write};
use zobrist_store::{PgnHistory, add_pgn_game, delete_pgn_game, list_pgn_games, replace_pgn_game};

thread_local! {
    static DIRECTORY: LazyCell<PathBuf> = LazyCell::new(scratch);
}

type Read = (Game, Option<Reason>);

fn read(path: &Path) -> Vec<Read> {
    let mut games = Vec::new();
    pgn::read_games(fs::File::open(path).expect("the file"), |entry| {
        if let Entry::Game { game, problem, .. } = entry {
            games.push((*game, problem.map(|problem| problem.reason)));
        }
    })
    .expect("damage in the text never ends the reading");
    games
}

fn text((game, problem): &Read) -> String {
    let mut text = Vec::new();
    pgn::write_game(game, &mut text).ok();
    format!("{:?} with {problem:?}", String::from_utf8_lossy(&text))
}

/// A short game with or without tags and moves, because the reader finds the start of a game by
/// its first tag.
fn new_game(kind: u8) -> Game {
    let tags = if kind & 1 == 0 {
        Vec::new()
    } else {
        vec![Tag {
            name: "Event".to_owned(),
            value: "Added by the fuzzer".to_owned(),
        }]
    };
    let mut game = GameBuilder::new(tags, ChessPosition::default());
    if kind & 2 != 0 {
        game.play_uci("e2e4".parse().expect("a move"))
            .expect("a legal move");
    }
    if kind & 4 != 0 {
        game.comment("A comment".to_owned());
    }
    game.finish(Outcome::Unknown)
}

fn check(change: u8, choice: u8, bytes: &[u8], directory: &Path) {
    let path = directory.join("games.pgn");
    write(&path, bytes);
    let mut games = read(&path);
    let index = usize::from(choice) % (games.len() + 1);
    let number = NonZeroU64::new(index as u64 + 1).expect("games count from one");
    // A game of the same file has tags and text like its neighbours.
    let game = match games.get(usize::from(change >> 5)) {
        Some((game, _)) if change & 4 != 0 => game.clone(),
        _ => new_game(change >> 2),
    };
    // A tag line that the file breaks off is read in another way once a line follows it. It can
    // then even stand in a game of its own.
    let unfinished = matches!(games.last(), Some((_, Some(Reason::UnreadableTagLine))));
    let accepted = match change % 4 {
        0 => {
            let added = add_pgn_game(&path, &game, None);
            if unfinished {
                games.pop();
            }
            games.push((game, None));
            added.is_ok()
        }
        1 | 2 => {
            let replaced = replace_pgn_game(&path, number, &game, None, None).is_ok();
            if let Some(place) = games.get_mut(index) {
                *place = (game, None);
            }
            replaced
        }
        _ => {
            let history = directory.join("history");
            fs::remove_dir_all(&history).ok();
            let (rows, _, version) = list_pgn_games(&path).expect("the list of a readable file");
            assert_eq!(rows.len(), games.len());
            let history = PgnHistory {
                root: &history,
                captured_at: 0,
            };
            let deleted = delete_pgn_game(&path, number, &version, history);
            if index < games.len() {
                games.remove(index);
            }
            deleted.is_ok()
        }
    };
    if accepted {
        let mut after = read(&path);
        if unfinished && change.is_multiple_of(4) && after.len() > games.len() {
            after.drain(games.len() - 1..after.len() - 1);
        }
        assert_eq!(after.len(), games.len());
        for (number, (after, expected)) in (1..).zip(after.iter().zip(&games)) {
            assert!(
                after == expected,
                "game {number} became {} and was {}",
                text(after),
                text(expected)
            );
        }
    } else {
        assert_eq!(fs::read(&path).expect("the file"), bytes);
    }
}

fuzz_target!(|input: &[u8]| {
    let [change, choice, bytes @ ..] = input else {
        return;
    };
    DIRECTORY.with(|directory| check(*change, *choice, bytes, directory));
});
