//! Reads any bytes as what Lichess and ChessDB have stored about a position.
#![no_main]

use libfuzzer_sys::fuzz_target;
use serde_json::Value;
use zobrist_fuzz::within_memory;
use zobrist_online::{CloudEvaluation, CloudScore};

/// ChessDB answers a position of up to seven pieces from its tablebase, so there is one with more
/// and one with fewer. White moves in the first of each two and Black in the second.
const POSITIONS: [[&str; 2]; 2] = [
    [
        "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
        "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 1",
    ],
    [
        "8/8/4k3/8/2pP4/2P5/4K3/2R1r3 w - - 0 60",
        "8/8/4k3/8/2pP4/2P5/4K3/2R1r3 b - - 0 60",
    ],
];

/// The lines of an evaluation, none of them empty or endless.
fn lines(evaluation: CloudEvaluation, most: usize) -> Vec<(CloudScore, Vec<String>)> {
    let lines = evaluation.into_lines();
    assert!((1..=most).contains(&lines.len()));
    for (_, moves) in &lines {
        assert!((1..=256).contains(&moves.len()));
        assert!(moves.iter().all(|text| !text.is_empty()));
    }
    lines
}

fn opposite(score: CloudScore) -> CloudScore {
    match score {
        CloudScore::Centipawns(score) => CloudScore::Centipawns(-score),
        CloudScore::Mate(moves) => CloudScore::Mate(-moves),
        CloudScore::Tablebase(outcome) => CloudScore::Tablebase(outcome.opposite()),
    }
}

/// The scores of ChessDB belong to the side to move, so the same reply means the opposite result
/// when the other side moves.
fn check_chessdb(reply: &[u8], [white, black]: [&str; 2]) {
    let read = |fen| CloudEvaluation::from_chessdb(reply, fen);
    let (white, black) = match (read(white), read(black)) {
        (Ok(Some(white)), Ok(Some(black))) => (white, black),
        (white, black) => {
            assert_eq!(white, black);
            return;
        }
    };
    assert_ne!(white.depth(), Some(0));
    assert_eq!(white.depth(), black.depth());
    let (mut white, black) = (lines(white, 1), lines(black, 1));
    white[0].0 = opposite(white[0].0);
    assert_eq!(white, black);
}

/// Lichess repeats the position in its answer, and only an answer for that position counts.
fn check_lichess(answer: &[u8], fen: &str) {
    let Ok(mut answer) = serde_json::from_slice::<Value>(answer) else {
        return;
    };
    if let Some(fields) = answer.as_object_mut() {
        fields.insert("fen".to_owned(), fen.into());
    }
    let answer = answer.to_string();
    if let Some(evaluation) = CloudEvaluation::from_response(answer.as_bytes(), fen) {
        assert!(evaluation.depth().is_some_and(|depth| depth > 0));
        lines(evaluation, 5);
    }
    assert_eq!(
        CloudEvaluation::from_response(answer.as_bytes(), "elsewhere"),
        None
    );
}

fuzz_target!(|input: &[u8]| {
    within_memory(input.len(), 1 << 20, 1024, || {
        check_lichess(input, POSITIONS[0][0]);
        for sides in POSITIONS {
            check_chessdb(input, sides);
        }
    });
});
