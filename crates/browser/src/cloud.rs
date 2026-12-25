//! The chess rules behind the Cloud search of the web client. The page fetches the answers of the
//! server and asks here what they mean on the board.

use wasm_bindgen::prelude::wasm_bindgen;
use zobrist_core::editor::board_target;
use zobrist_core::rules::{CastlingRules, ChessPosition, Piece, WrittenMove, WrittenPosition};

use crate::games::read_game;

/// The squares of one continuation, as the player would move the piece on the board.
#[wasm_bindgen(getter_with_clone)]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CloudMove {
    /// The square that the piece leaves.
    pub from: String,
    /// The square that the player drops the piece on.
    pub to: String,
    /// The piece that a pawn becomes, by its name, if it promotes.
    pub promotion: Option<String>,
}

/// The squares of one move at a position.
#[wasm_bindgen(js_name = cloudMove)]
pub fn cloud_move(fen: &str, san: &str) -> Result<CloudMove, String> {
    squares(&position(fen)?, san).ok_or_else(|| format!("{san} is not a move at this position."))
}

/// Whether the main line of the game stands at the position after this many half-moves. Positions
/// are equal by placement, turn, castling rights and legal en passant, so move counters may differ.
#[wasm_bindgen(js_name = reachesPosition)]
pub fn reaches_position(pgn: &str, ply: usize, fen: &str) -> Result<bool, String> {
    let position = position(fen)?;
    let game = read_game(pgn)?;
    Ok(match ply.checked_sub(1) {
        None => *game.start_position() == position,
        Some(last) => game
            .steps()
            .nth(last)
            .is_some_and(|step| step.position_after() == position),
    })
}

fn position(fen: &str) -> Result<ChessPosition, String> {
    fen.parse::<WrittenPosition>()
        .map_err(|error| error.to_string())?
        .check(CastlingRules::Chess960, &[])
        .map_err(|_| "This position cannot come from a game.".to_owned())
}

fn squares(position: &ChessPosition, san: &str) -> Option<CloudMove> {
    let played = san.parse::<WrittenMove>().ok()?.to_move(position).ok()?;
    Some(CloudMove {
        from: played.from().to_string(),
        to: board_target(played).to_string(),
        promotion: played.promotion().map(|piece| {
            let name = match piece {
                Piece::Pawn => "pawn",
                Piece::Knight => "knight",
                Piece::Bishop => "bishop",
                Piece::Rook => "rook",
                Piece::Queen => "queen",
                Piece::King => "king",
            };
            name.to_owned()
        }),
    })
}
