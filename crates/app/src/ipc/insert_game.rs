//! Inserting a whole game from a collection or a PGN file into an open board.

use std::num::NonZeroU64;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use ts_rs::TS;
use zobrist_core::editor::{InsertGameError, Place};

use super::database_collection::chosen;
use super::{FirstStep, GamePicture, Games, Response};

/// A stored game to add to the notation of an open board as one variation.
#[derive(Clone, Deserialize, TS)]
pub struct InsertedGame {
    /// The open board that receives the moves.
    game: usize,
    /// Collection or PGN file containing the game. It stays unchanged.
    path: PathBuf,
    /// Present for a PGN file: the version its list was read from.
    #[ts(optional)]
    pgn_version: Option<String>,
    /// The original game number.
    #[ts(type = "number")]
    number: NonZeroU64,
}

/// What inserting a game did to the open board.
#[derive(Debug, PartialEq, Eq, Serialize, TS)]
#[serde(tag = "type")]
pub enum InsertGameAnswer {
    /// All new moves became one undoable edit.
    Inserted {
        /// The game with the new moves and the board still at its place.
        picture: Box<GamePicture>,
        /// The place that the first new move follows.
        after: Vec<usize>,
    },
    /// The board already has every move of the game.
    Present,
    /// The board stays as it was.
    Refused {
        /// A sentence for the player.
        reason: String,
    },
}

impl InsertedGame {
    pub(super) fn insert(self) -> FirstStep {
        FirstStep::blocking_work(move || {
            let read = chosen(&self.path, self.pgn_version.as_deref(), &[self.number]);
            move |games: &mut Games| {
                let refused = |reason: &str| InsertGameAnswer::Refused {
                    reason: reason.to_owned(),
                };
                let answer = match (read.as_deref(), games.open_games.get_mut(&self.game)) {
                    (Err(error), _) => refused(&error.to_string()),
                    (Ok([inserted]), Some(open)) => {
                        match open.edit(|editor| editor.insert_game(inserted)) {
                            Ok(Some(Place(after))) => InsertGameAnswer::Inserted {
                                picture: Box::new(open.picture()),
                                after,
                            },
                            Ok(None) => InsertGameAnswer::Present,
                            Err(InsertGameError::NeverMeets) => refused(
                                "This game starts from another position and never reaches the one on the board.",
                            ),
                            Err(InsertGameError::NullMove) => {
                                refused("This game passes a turn, so its moves cannot be inserted.")
                            }
                            Err(InsertGameError::TooDeep) => {
                                refused("The variations of this board are nested too deeply.")
                            }
                        }
                    }
                    (Ok(_), _) => refused("This board is closed."),
                };
                Response::InsertGame { answer }
            }
        })
    }
}

#[cfg(test)]
mod tests {
    use std::{fs, io};

    use serde_json::{Value, json};
    use zobrist_store::{import_pgn, list_pgn_games};

    use super::*;
    use crate::ipc::Request;

    const MODEL_GAMES: &str = r#"[Event "Harbor Open"]
[Date "1990.05.01"]
[White "Ada"]
[Black "Ben"]
[Result "1-0"]

1. e4 e5 {Solid} 2. Nf3 1-0

[White "Cora"]
[SetUp "1"]
[FEN "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1"]
[Result "*"]

1. e4 *

[White "Dan"]
[Result "*"]

1. e4 -- 2. d4 *
"#;

    #[test]
    fn a_game_of_a_collection_or_a_pgn_file_becomes_a_variation_of_the_open_board() -> io::Result<()>
    {
        let directory = tempfile::tempdir()?;
        let pgn = directory.path().join("Model.pgn");
        let club = directory.path().join("Club.zobrist");
        fs::write(&pgn, MODEL_GAMES)?;
        import_pgn(&pgn, &club, |_| Ok(())).unwrap();
        let bytes = fs::read(&club)?;
        let (_, _, version) = list_pgn_games(&pgn)?;
        for source in [
            json!({"path": club}),
            json!({"path": pgn, "pgn_version": version}),
        ] {
            let mut games = Games::default();
            let game = games.open_pgn("1. e4 c5 *").unwrap().game;
            let insert = |games: &mut Games, game: usize, number: u64| -> io::Result<Value> {
                let mut request = json!({"type": "InsertGame", "game": game, "number": number});
                for (name, value) in source.as_object().unwrap() {
                    request[name] = value.clone();
                }
                let request: Request = serde_json::from_value(request)?;
                Ok(json!(games.answer(request))["answer"].take())
            };
            let text =
                |games: &mut Games| json!(games.answer(Request::GamePgn { game }))["text"].take();
            let inserted = insert(&mut games, game, 1)?;
            assert_eq!(inserted["type"], "Inserted");
            assert_eq!(inserted["after"], json!([0]));
            assert_eq!(inserted["picture"]["place"], json!([]));
            let after = "1. e4 c5 (1... e5 2. Nf3 {Ada – Ben, Harbor Open 1990, 1-0}) *\n";
            assert_eq!(text(&mut games), after);
            assert_eq!(insert(&mut games, game, 1)?, json!({"type": "Present"}));
            for (game, number, reason) in [
                (
                    game,
                    2,
                    "This game starts from another position and never reaches the one on the board.",
                ),
                (
                    game,
                    3,
                    "This game passes a turn, so its moves cannot be inserted.",
                ),
                (game + 1, 1, "This board is closed."),
            ] {
                assert_eq!(
                    insert(&mut games, game, number)?,
                    json!({"type": "Refused", "reason": reason})
                );
            }
            assert_eq!(insert(&mut games, game, 4)?["type"], "Refused");
            assert_eq!(text(&mut games), after);
            assert_eq!(
                json!(games.answer(Request::Undo { game }))["picture"]["place"],
                json!([])
            );
            assert_eq!(text(&mut games), "1. e4 c5 *\n");
        }
        assert_eq!(fs::read(&club)?, bytes);
        assert_eq!(fs::read_to_string(&pgn)?, MODEL_GAMES);
        Ok(())
    }
}
