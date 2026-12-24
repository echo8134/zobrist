use serde::Serialize;
use shakmaty::{Chess, EnPassantMode, Position, fen::Fen, uci::UciMove};
use ts_rs::TS;
use zobrist_core::game::Move;
use zobrist_online::{TablebaseError, TablebaseResult};

use super::database_games::Continuation;
use super::{FirstStep, Games, Response};

const MAX_PIECES: usize = 7;

/// The tablebase result for one legal move, from the moving side's perspective.
#[derive(Debug, PartialEq, Eq, Serialize, TS)]
pub struct TablebaseMove {
    san: String,
    play: Continuation,
    outcome: String,
    /// The mate distance, or the distance to the next capture or pawn move.
    distance: Option<String>,
}

/// What the board shows after an explicit tablebase lookup.
#[derive(Debug, PartialEq, Eq, Serialize, TS)]
#[serde(tag = "type")]
pub enum TablebaseAnswer {
    /// The position and legal moves, best moves first.
    Evaluated {
        /// The result for the side to move.
        outcome: String,
        /// The mate distance, or the distance to the next capture or pawn move.
        distance: Option<String>,
        /// The result for that same side after each move.
        moves: Vec<TablebaseMove>,
    },
    /// The position was ineligible or the site could not provide a result.
    Refused {
        /// The message to show on the board.
        reason: String,
    },
}

pub(super) fn unavailable_reason(position: &Chess) -> Option<String> {
    let count = position.board().occupied().count();
    (count > MAX_PIECES).then(|| {
        format!("This lookup supports at most {MAX_PIECES} pieces ({count} on the board).")
    })
}

/// Answers none if a row is not a legal move here.
fn evaluated(position: &Chess, result: TablebaseResult) -> Option<TablebaseAnswer> {
    let moves = result
        .moves
        .into_iter()
        .map(|row| {
            let legal = row.uci.parse::<UciMove>().ok()?.to_move(position).ok()?;
            Some(TablebaseMove {
                san: row.san,
                play: Continuation::from_move(Move::Legal(legal), position.turn())?,
                outcome: row.outcome.to_string(),
                distance: row.distance.map(|distance| distance.to_string()),
            })
        })
        .collect::<Option<_>>()?;
    Some(TablebaseAnswer::Evaluated {
        outcome: result.outcome.to_string(),
        distance: result.distance.map(|distance| distance.to_string()),
        moves,
    })
}

impl Games {
    pub(super) fn tablebase(&self, game: usize, revision: usize) -> FirstStep {
        let refused = |reason| {
            FirstStep::Answer(Box::new(Response::LookupTablebase {
                answer: TablebaseAnswer::Refused { reason },
            }))
        };
        let Some(open) = self
            .open_games
            .get(&game)
            .filter(|open| open.position.revision == revision)
        else {
            return refused("The board position has changed.".to_owned());
        };
        let position = open.editor.position().clone();
        if let Some(reason) = unavailable_reason(&position) {
            return refused(reason);
        }
        let fen = Fen::from_position(&position, EnPassantMode::Legal).to_string();
        FirstStep::blocking_work(move || {
            let answer = zobrist_online::lookup_tablebase(&fen)
                .and_then(|result| evaluated(&position, result).ok_or(TablebaseError::Unavailable))
                .unwrap_or_else(|error| TablebaseAnswer::Refused {
                    reason: error.to_string(),
                });
            move |_: &mut Games| Response::LookupTablebase { answer }
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ipc::Request;
    use zobrist_online::{TablebaseDistance, TablebaseOutcome};

    #[test]
    fn only_the_clicked_revision_with_at_most_seven_pieces_can_start_a_request() {
        let mut games = Games::default();
        for (fen, count) in [
            ("4k3/ppp5/8/8/8/8/PP6/4K3 w - - 0 1", 7),
            ("4k3/ppp5/8/8/8/8/PPP5/4K3 w - - 0 1", 8),
        ] {
            let opened = games
                .open_pgn(&format!("[SetUp \"1\"]\n[FEN \"{fen}\"]\n\n*"))
                .unwrap();
            let game = opened.game;
            let revision = opened.picture.revision;
            let request = Request::LookupTablebase { game, revision };
            if count == 7 {
                assert!(matches!(
                    games.begin(request, &crate::ipc::SaveHistory::Disabled),
                    FirstStep::BlockingWork(_)
                ));
            } else {
                assert_eq!(
                    games.answer(request),
                    Response::LookupTablebase {
                        answer: TablebaseAnswer::Refused {
                            reason: "This lookup supports at most 7 pieces (8 on the board)."
                                .to_owned()
                        }
                    }
                );
            }
            assert_eq!(
                games.answer(Request::LookupTablebase {
                    game,
                    revision: revision + 1
                }),
                Response::LookupTablebase {
                    answer: TablebaseAnswer::Refused {
                        reason: "The board position has changed.".to_owned()
                    }
                }
            );
        }
    }

    #[test]
    fn a_listed_promotion_can_be_played_and_an_illegal_move_refuses_the_answer() {
        let position = "8/P6k/8/8/8/8/8/K7 w - - 0 1"
            .parse::<Fen>()
            .unwrap()
            .into_position::<Chess>(shakmaty::CastlingMode::Standard)
            .unwrap();
        let result = |uci: &str| TablebaseResult {
            outcome: TablebaseOutcome::Win,
            distance: Some(TablebaseDistance::Mate(19)),
            moves: vec![zobrist_online::TablebaseMove {
                uci: uci.to_owned(),
                san: "a8=R".to_owned(),
                outcome: TablebaseOutcome::Win,
                distance: Some(TablebaseDistance::Zeroing(1)),
            }],
        };
        assert_eq!(
            serde_json::to_value(evaluated(&position, result("a7a8r"))).unwrap(),
            serde_json::json!({
                "type": "Evaluated",
                "outcome": "Win",
                "distance": "Mate in 10",
                "moves": [{
                    "san": "a8=R",
                    "play": { "from": "a7", "to": "a8", "promotion": "rook" },
                    "outcome": "Win",
                    "distance": "DTZ 1",
                }],
            })
        );
        assert_eq!(evaluated(&position, result("a1a3")), None);
    }
}
