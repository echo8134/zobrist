//! Reads text as a position and as moves in it, and plays what it can. The first line is a FEN,
//! every further word is a move.
#![no_main]

use libfuzzer_sys::fuzz_target;
use zobrist_core::rules::{
    CastlingRules, ChessPosition, Coordinates, Fault, Piece, Square, WrittenMove, WrittenPosition,
};
use zobrist_fuzz::within_memory;

const FORGIVEN: [&[Fault]; 3] = [
    &[],
    &[Fault::ImpossibleCheck],
    &[Fault::ImpossibleCheck, Fault::TooManyPieces],
];

/// Every answer about a position agrees with the others.
fn inspect(position: &ChessPosition) {
    let rules = position.castling_rules();
    let read: WrittenPosition = position.fen().parse().expect("a FEN of our own");
    assert_eq!(read.check(rules, FORGIVEN[2]).as_ref(), Ok(position));
    let moves = position.legal_moves();
    assert!(moves.len() <= 512, "{}", position.fen());
    assert!(!(position.is_checkmate() && position.is_stalemate()));
    assert_eq!(
        moves.is_empty(),
        position.is_checkmate() || position.is_stalemate()
    );
    for chess_move in moves {
        let notation = position.notation(chess_move);
        let written: WrittenMove = notation.parse().expect("notation of our own");
        assert_eq!(written.to_move(position), Ok(chess_move), "{notation}");
        let coordinates = Coordinates::of(chess_move, rules);
        let read: Coordinates = coordinates.to_string().parse().expect("our coordinates");
        assert_eq!(read.to_move(position), Some(chess_move), "{coordinates}");
        let stored =
            position.legal_move(chess_move.from(), chess_move.to(), chess_move.promotion());
        assert_eq!(stored, Some(chess_move));
    }
}

fn play(text: &str) {
    let (first, rest) = text.split_once('\n').unwrap_or((text, ""));
    let Ok(written) = first.parse::<WrittenPosition>() else {
        return;
    };
    assert_eq!(written.to_string().parse(), Ok(written.clone()));
    let own = written.castling_rules();
    for rules in [CastlingRules::Standard, CastlingRules::Chess960] {
        for forgiven in FORGIVEN {
            let Ok(mut position) = written.check(rules, forgiven) else {
                continue;
            };
            inspect(&position);
            if rules != own {
                continue;
            }
            for word in rest.split_whitespace().take(200) {
                let notation = word.parse::<WrittenMove>().ok();
                let coordinates = word.parse::<Coordinates>().ok();
                let found = notation
                    .and_then(|written| written.to_move(&position).ok())
                    .or_else(|| coordinates?.to_move(&position));
                // Any two bytes are also a stored move.
                let found = found.or_else(|| {
                    let bytes = word.as_bytes().first_chunk::<2>()?;
                    let stored = u16::from_le_bytes(*bytes);
                    let square = |shift: u16| Square::from_index((stored >> shift & 63) as u8);
                    let promotion = Piece::ALL.get(usize::from(stored >> 12)).copied();
                    position.legal_move(square(0)?, square(6)?, promotion)
                });
                if let Some(found) = found {
                    position.play(found);
                    inspect(&position);
                } else if word == "--"
                    && let Some(passed) = position.passed()
                {
                    position = passed;
                }
            }
        }
    }
}

fuzz_target!(|bytes: &[u8]| {
    let text = String::from_utf8_lossy(bytes);
    within_memory(bytes.len(), 100_000, 64, || play(&text));
});
