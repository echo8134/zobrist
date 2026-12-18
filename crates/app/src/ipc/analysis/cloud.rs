//! Stored evaluations belong to a position independently of any local search.

use serde::Serialize;
use shakmaty::{CastlingMode, Chess, Color, EnPassantMode, Position, fen::Fen, uci::UciMove};
use ts_rs::TS;
use zobrist_engine::Score;
use zobrist_online::{CloudEvaluation, CloudScore, FetchError, lookup_cloud};

use super::super::{FirstStep, Games, Response};
use super::{AnalysisLine, VariationAnswer};

/// A single snapshot, never a running engine.
#[derive(Debug, PartialEq, Eq, Serialize, TS)]
#[serde(tag = "type")]
pub enum CloudAnswer {
    /// Lines replayed from the requested position.
    Evaluated {
        /// Depth of the stored search.
        depth: u32,
        /// Ranked legal variations.
        lines: Vec<AnalysisLine>,
    },
    /// Lichess has no stored analysis for this position.
    Missing,
    /// The position changed or the lookup failed.
    Refused {
        /// Explanation for the player.
        reason: String,
    },
}

impl CloudAnswer {
    fn from_lookup(result: Result<Option<CloudEvaluation>, FetchError>, position: &Chess) -> Self {
        let reason = match result {
            Ok(Some(evaluation)) => {
                let depth = evaluation.depth();
                let mut lines = Vec::new();
                for (score, moves) in evaluation.into_lines() {
                    let score = match score {
                        CloudScore::Centipawns(value) => Score::Centipawns(value),
                        CloudScore::Mate(value) => Score::Mate(value.get()),
                    };
                    if let Some(line) = AnalysisLine::replay(moves, score, Color::White, position)
                        && !lines
                            .iter()
                            .any(|other: &AnalysisLine| other.notation == line.notation)
                    {
                        lines.push(line);
                    }
                }
                if !lines.is_empty() {
                    return Self::Evaluated { depth, lines };
                }
                "Lichess returned no legal variations."
            }
            Ok(None) => return Self::Missing,
            Err(FetchError::RateLimited) => "Lichess has paused requests. Wait at least a minute.",
            Err(_) => "Lichess Cloud is unavailable. Try again later.",
        };
        Self::Refused {
            reason: reason.into(),
        }
    }
}

fn changed() -> Response {
    Response::LookupCloud {
        answer: CloudAnswer::Refused {
            reason: "The board position has changed.".into(),
        },
    }
}

impl Games {
    pub(in crate::ipc) fn cloud(&self, game: usize, revision: usize) -> FirstStep {
        let Some(open) = self
            .open_games
            .get(&game)
            .filter(|open| open.position.revision == revision)
        else {
            return FirstStep::Answer(Box::new(changed()));
        };
        let position = open.editor.position().clone();
        if position.castles().mode() != CastlingMode::Standard {
            return FirstStep::Answer(Box::new(Response::LookupCloud {
                answer: CloudAnswer::Refused {
                    reason: "Lichess Cloud supports standard chess here.".into(),
                },
            }));
        }
        let fen = Fen::from_position(&position, EnPassantMode::Legal).to_string();
        FirstStep::blocking_work(move || {
            let answer = CloudAnswer::from_lookup(lookup_cloud(&fen), &position);
            move |games: &mut Games| games.show_cloud(game, revision, answer)
        })
    }

    fn show_cloud(&mut self, game: usize, revision: usize, answer: CloudAnswer) -> Response {
        let Some(open) = self
            .open_games
            .get_mut(&game)
            .filter(|open| open.position.revision == revision)
        else {
            return changed();
        };
        if let CloudAnswer::Evaluated { lines, .. } = &answer {
            open.position.cloud_lines = lines.iter().map(|line| line.moves.clone()).collect();
        }
        Response::LookupCloud { answer }
    }

    pub(in crate::ipc) fn add_cloud_variation(
        &mut self,
        game: usize,
        revision: usize,
        moves: &[String],
    ) -> VariationAnswer {
        let Some(open) = self.open_games.get_mut(&game) else {
            return VariationAnswer::Refused;
        };
        if open.position.revision != revision
            || !open.position.cloud_lines.iter().any(|line| line == moves)
        {
            return VariationAnswer::Refused;
        }
        let Ok(moves) = moves
            .iter()
            .map(|text| text.parse::<UciMove>())
            .collect::<Result<Vec<_>, _>>()
        else {
            return VariationAnswer::Refused;
        };
        VariationAnswer::insert(open, &moves)
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::ipc::Request;

    fn stored(position: &Chess, depth: u32, lines: &serde_json::Value) -> CloudEvaluation {
        let fen = Fen::from_position(position, EnPassantMode::Legal).to_string();
        let reply = json!({"fen":fen, "depth":depth, "knodes":100, "pvs":lines});
        CloudEvaluation::from_response(reply.to_string().as_bytes(), &fen).unwrap()
    }

    #[test]
    fn black_to_move_keeps_white_scores_and_replays_lichess_castling() {
        let position = "r1bqkbnr/pppp1ppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3"
            .parse::<Fen>()
            .unwrap()
            .into_position(CastlingMode::Standard)
            .unwrap();
        let evaluation = stored(
            &position,
            60,
            &json!([
                {"moves":"g8f6 e1h1","cp":18},
                {"moves":"a7a6 b5a8","cp":19}
            ]),
        );
        assert_eq!(
            CloudAnswer::from_lookup(Ok(Some(evaluation)), &position),
            CloudAnswer::Evaluated {
                depth: 60,
                lines: vec![AnalysisLine {
                    moves: vec!["g8f6".into(), "e1h1".into()],
                    evaluation: "+0.18".into(),
                    notation: "3... Nf6 4. O-O".into(),
                }],
            }
        );
    }

    #[test]
    fn mate_and_missing_evaluations_are_distinct() {
        let position = "8/8/8/8/8/5kq1/8/7K b - - 0 1"
            .parse::<Fen>()
            .unwrap()
            .into_position(CastlingMode::Standard)
            .unwrap();
        let evaluation = stored(&position, 1, &json!([{"moves":"g3g2","mate":-1}]));
        assert_eq!(
            CloudAnswer::from_lookup(Ok(Some(evaluation)), &position),
            CloudAnswer::Evaluated {
                depth: 1,
                lines: vec![AnalysisLine {
                    moves: vec!["g3g2".into()],
                    evaluation: "Black mates in 1".into(),
                    notation: "1... Qg2#".into(),
                }],
            }
        );
        assert_eq!(
            CloudAnswer::from_lookup(Ok(None), &position),
            CloudAnswer::Missing
        );
        assert_eq!(
            CloudAnswer::from_lookup(Err(FetchError::RateLimited), &position),
            CloudAnswer::Refused {
                reason: "Lichess has paused requests. Wait at least a minute.".into(),
            }
        );
    }

    #[test]
    fn only_a_complete_returned_line_on_its_original_board_can_be_added() {
        let mut games = Games::default();
        let Response::NewGame { game, .. } = games.answer(Request::NewGame) else {
            unreachable!()
        };
        let Response::NewGame { game: other, .. } = games.answer(Request::NewGame) else {
            unreachable!()
        };
        let moves = vec!["e2e4".to_owned(), "c7c5".to_owned()];
        let evaluation = || {
            CloudAnswer::from_lookup(
                Ok(Some(stored(
                    &Chess::default(),
                    20,
                    &json!([{"moves":"e2e4 c7c5","cp":23}]),
                ))),
                &Chess::default(),
            )
        };
        let add = |game, moves| Request::AddCloudVariation {
            game,
            revision: 0,
            moves,
        };
        let refused = Response::AddCloudVariation {
            answer: VariationAnswer::Refused,
        };
        games.show_cloud(game, 0, evaluation());
        assert_eq!(games.answer(add(other, moves.clone())), refused);
        assert_eq!(games.answer(add(game, vec!["e2e4".into()])), refused);
        assert!(matches!(
            games.answer(add(game, moves.clone())),
            Response::AddCloudVariation {
                answer: VariationAnswer::Added { .. }
            }
        ));
        assert_eq!(
            games.answer(add(game, moves.clone())),
            Response::AddCloudVariation {
                answer: VariationAnswer::Present
            }
        );
        assert!(matches!(
            games.answer(Request::SetStartPosition {
                game,
                fen: Some(
                    "8/8/8/8/8/5kq1/8/7K b - - 0 1"
                        .parse::<Fen>()
                        .unwrap()
                        .into_position(CastlingMode::Standard)
                        .unwrap(),
                ),
            }),
            Response::SetStartPosition {
                change: Some(crate::ipc::PositionChange { refused: false, .. })
            }
        ));
        assert_eq!(games.show_cloud(game, 0, evaluation()), changed());
        assert_eq!(
            games.answer(Request::LookupCloud { game, revision: 0 }),
            changed()
        );
        assert_eq!(games.answer(add(game, moves)), refused);
    }
}
