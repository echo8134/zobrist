//! Finds games by pieces on their squares.

use std::sync::Arc;

use zobrist_core::rules::{Board, Color, Piece, Squares};

use crate::{Database, GameSet, OpenError, PgnGameRow};

/// Pieces that stand on their squares at the same time in a main line.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PlacementQuery {
    /// The wanted pieces.
    pub pieces: Board,
    /// Whether every other square is empty.
    pub exact: bool,
    /// Whether the pieces may also stand mirrored between the sides with their colours exchanged.
    pub reversed: bool,
}

/// The wanted pieces that do not stand on their squares.
fn missing(wanted: &Board, board: &Board) -> Squares {
    let of_colors = Color::BOTH.map(|color| wanted.of(color) & !board.of(color));
    let of_roles = Piece::ALL.map(|piece| wanted.all(piece) & !board.all(piece));
    of_colors
        .into_iter()
        .chain(of_roles)
        .fold(Squares::NONE, |all, some| all | some)
}

/// Whether no later position can have the pieces. A pawn never returns to its first square, and
/// no side gets more pieces.
fn is_out_of_reach(wanted: &Board, missing: Squares, board: &Board) -> bool {
    let first_squares = wanted.of(Color::White) & Squares::on_rank(1)
        | wanted.of(Color::Black) & Squares::on_rank(6);
    !(missing & wanted.all(Piece::Pawn) & first_squares).is_empty()
        || Color::BOTH
            .iter()
            .any(|&color| board.of(color).count() < wanted.of(color).count())
}

impl Database {
    /// Finds the games whose main line had the pieces on their squares among those whose row
    /// passes the test. The answer says nothing about other games. The collection keeps the
    /// latest answer, so asking again for the same pieces reads only games that no earlier test
    /// let pass.
    pub fn games_with_placement(
        &self,
        query: &PlacementQuery,
        among: impl Fn(&PgnGameRow) -> bool + Sync,
    ) -> Result<Arc<GameSet>, OpenError> {
        let mut wanted = vec![query.pieces];
        if query.reversed {
            wanted.push(query.pieces.mirrored());
        }
        self.matching_games(
            &self.indexes.with_placement,
            query,
            among,
            |games, number| {
                let reached = games
                    .at(number - 1)?
                    .any_position(&mut Vec::new(), |position| {
                        let board = position.board();
                        let mut within_reach = false;
                        for pieces in &wanted {
                            let missing = missing(pieces, board);
                            if missing.is_empty() && (!query.exact || pieces == board) {
                                return Some(true);
                            }
                            within_reach |= !is_out_of_reach(pieces, missing, board);
                        }
                        (!within_reach).then_some(false)
                    });
                Ok(reached?)
            },
        )
    }
}
