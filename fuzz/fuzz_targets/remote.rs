//! Reads any bytes as a message between an app, the web server and a computer that runs an
//! engine, and checks what the engine is told about the position that an app asks for.
#![no_main]

use std::fmt::Debug;

use libfuzzer_sys::fuzz_target;
use serde::{Serialize, de::DeserializeOwned};
use zobrist_core::game::Move;
use zobrist_core::rules::{CastlingRules, Coordinates, WrittenPosition};
use zobrist_engine::LineCount;
use zobrist_engine::remote::{Answer, Follow, Report, Request};
use zobrist_fuzz::within_memory;

/// Reads a message, which must come back from what is written of it.
fn read<M: Debug + DeserializeOwned + PartialEq + Serialize>(bytes: &[u8]) -> Option<M> {
    let message = serde_json::from_slice::<M>(bytes).ok()?;
    let written = serde_json::to_vec(&message).expect("every message is written");
    let again = serde_json::from_slice::<M>(&written).expect("a written message is read");
    assert_eq!(again, message);
    Some(message)
}

/// Replays what the engine is told. It must be a legal game with small counters.
fn check(follow: &Follow) {
    let Some(position) = follow.position() else {
        return;
    };
    assert_eq!(position.chess960, follow.chess960);
    let told = position.command.strip_prefix("position ");
    let told = told.expect("the engine is told a position");
    let (start, moves) = told.split_once(" moves ").unwrap_or((told, ""));
    let rules = if position.chess960 {
        CastlingRules::Chess960
    } else {
        CastlingRules::Standard
    };
    let start = start.strip_prefix("fen ").map_or_else(
        || {
            assert_eq!(start, "startpos");
            WrittenPosition::start()
        },
        |fen| fen.parse().expect("a readable FEN"),
    );
    let start = start.check(rules, &[]).expect("a legal start");
    assert!(start.halfmoves() <= 150 && start.fullmoves().get() <= 5000);

    let mut reached = start.clone();
    let mut played = Vec::new();
    for coordinates in moves.split_ascii_whitespace() {
        let coordinates: Coordinates = coordinates.parse().expect("a readable move");
        let chess_move = coordinates.to_move(&reached).expect("a legal move");
        reached.play(chess_move);
        played.push(Move::Legal(chess_move));
    }
    assert_eq!(played.len(), follow.moves.len());
    let again = Follow::new(follow.search, &start, &played, &reached, follow.lines);
    let again = again.position().expect("the same game");
    assert_eq!(again.command, position.command);
}

fuzz_target!(|input: &[u8]| {
    within_memory(input.len(), 1 << 20, 256, || {
        if let Some(Request::Follow(follow)) = read(input) {
            check(&follow);
        }
        read::<Report>(input);
        read::<Answer>(input);
        // A FEN and moves without the marks of JSON get much further.
        let Ok(text) = std::str::from_utf8(input) else {
            return;
        };
        let (start, moves) = text.split_once('\n').unwrap_or((text, ""));
        for chess960 in [false, true] {
            check(&Follow {
                search: 0,
                start: (!start.is_empty()).then(|| start.to_owned()),
                moves: moves
                    .split(' ')
                    .filter(|text| !text.is_empty())
                    .map(str::to_owned)
                    .collect(),
                lines: LineCount::try_from(1).expect("one line"),
                chess960,
            });
        }
    });
});
