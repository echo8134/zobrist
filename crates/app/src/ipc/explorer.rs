//! Lichess opening statistics for a single revision of an open board.

use std::path::Path;

use serde::{Deserialize, Serialize};
use shakmaty::{Chess, EnPassantMode, Position, fen::Fen, san::SanPlus, uci::UciMove};
use ts_rs::TS;
use zobrist_core::game::Move;
use zobrist_online::{ExplorerResult, ExplorerSource, ExplorerStats, FetchError};

use super::{SharedGames, accounts::explorer_token, database_games::Continuation};

#[derive(Clone, Copy, Deserialize, TS)]
enum ExplorerDatabase {
    Masters,
    Online,
}

/// The view names a board, never an address, credential or arbitrary FEN.
#[derive(Deserialize, TS)]
pub struct ExplorerQuery {
    game: usize,
    revision: usize,
    source: ExplorerDatabase,
}

/// Exact outcome counts for a position or one continuation.
#[derive(Debug, PartialEq, Eq, Serialize, TS)]
pub struct ExplorerCounts {
    #[ts(type = "number")]
    games: u64,
    #[ts(type = "number")]
    white: u64,
    #[ts(type = "number")]
    draws: u64,
    #[ts(type = "number")]
    black: u64,
}

impl From<ExplorerStats> for ExplorerCounts {
    fn from(
        ExplorerStats {
            white,
            draws,
            black,
        }: ExplorerStats,
    ) -> Self {
        Self {
            games: white + draws + black,
            white,
            draws,
            black,
        }
    }
}

/// A verified move and its game counts.
#[derive(Debug, PartialEq, Eq, Serialize, TS)]
pub struct ExplorerMove {
    san: String,
    play: Continuation,
    counts: ExplorerCounts,
}

/// The ranked continuations or a message for the requesting tile.
#[derive(Debug, PartialEq, Eq, Serialize, TS)]
#[serde(tag = "type")]
pub enum ExplorerAnswer {
    /// Position totals include games outside the displayed moves.
    Found {
        /// Wins and draws for the whole position.
        counts: ExplorerCounts,
        /// The most frequently played moves.
        moves: Vec<ExplorerMove>,
    },
    /// The account, position or service is unavailable.
    Refused {
        /// A message without any credentials.
        reason: String,
    },
}

const CHANGED: &str = "The board position has changed.";
const CONNECT: &str = "Connect Lichess in User to use the opening explorer.";
const UNAVAILABLE: &str = "The Lichess opening explorer is busy or unavailable. Try again.";

impl ExplorerQuery {
    pub(super) fn lookup(
        self,
        games: &SharedGames,
        directory: &Path,
        fetch: impl FnOnce(ExplorerSource, &str, &str) -> Result<ExplorerResult, FetchError>,
    ) -> ExplorerAnswer {
        let refused = |reason: &str| ExplorerAnswer::Refused {
            reason: reason.to_owned(),
        };
        let current = || {
            games
                .games
                .blocking_lock()
                .open_games
                .get(&self.game)
                .filter(|open| open.position.revision == self.revision)
                .map(|open| open.editor.position().clone())
        };
        let Some(position) = current() else {
            return refused(CHANGED);
        };
        let token = match explorer_token(directory) {
            Ok(Some(token)) => token,
            Ok(None) => return refused(CONNECT),
            Err(_) => return refused("Could not read the Lichess account. Check User."),
        };
        let source = match self.source {
            ExplorerDatabase::Masters => ExplorerSource::Masters,
            ExplorerDatabase::Online => ExplorerSource::Online,
        };
        let fen = Fen::from_position(&position, EnPassantMode::Legal).to_string();
        let result = fetch(source, &fen, &token);
        if current().is_none() {
            return refused(CHANGED);
        }
        if explorer_token(directory).ok().flatten().as_ref() != Some(&token) {
            return refused("The connected Lichess account changed. Check User.");
        }
        match result {
            Ok(result) => continuations(&position, result).unwrap_or_else(|| refused(UNAVAILABLE)),
            Err(error @ (FetchError::Unauthorized | FetchError::RateLimited)) => {
                refused(&error.to_string())
            }
            Err(_) => refused(UNAVAILABLE),
        }
    }
}

fn continuations(position: &Chess, result: ExplorerResult) -> Option<ExplorerAnswer> {
    let mut moves = Vec::new();
    for row in result.moves {
        let legal = row.uci.parse::<UciMove>().ok()?.to_move(position).ok()?;
        let play = Continuation::from_move(Move::Legal(legal), position.turn())?;
        if moves.iter().any(|entry: &ExplorerMove| entry.play == play) {
            return None;
        }
        moves.push(ExplorerMove {
            san: SanPlus::from_move(position.clone(), legal).to_string(),
            play,
            counts: row.stats.into(),
        });
    }
    Some(ExplorerAnswer::Found {
        counts: result.stats.into(),
        moves,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ipc::{AccountRequest, DesktopRequest, Request, Response};
    use serde_json::json;
    use std::{fs, io};

    fn fixture(uci: &str) -> ExplorerResult {
        ExplorerResult {
            stats: ExplorerStats {
                white: 7,
                draws: 2,
                black: 4,
            },
            moves: vec![zobrist_online::ExplorerMove {
                uci: uci.to_owned(),
                stats: ExplorerStats {
                    white: 3,
                    draws: 1,
                    black: 2,
                },
            }],
        }
    }

    #[test]
    fn explorer_lookup_reads_only_the_connected_grant_and_plays_a_verified_move() -> io::Result<()>
    {
        let directory =
            std::env::temp_dir().join(format!("zobrist-explorer-{}", std::process::id()));
        fs::create_dir(&directory)?;
        let accounts = directory.join("accounts.json");
        let games = SharedGames::default();
        let _opened = games.games.blocking_lock().answer(Request::NewGame);
        let query = || {
            let request: DesktopRequest = serde_json::from_value(json!({
                "type":"LookupExplorer", "game":1, "revision":0, "source":"Online"
            }))
            .unwrap();
            let DesktopRequest::Account(AccountRequest::LookupExplorer(query)) = request else {
                unreachable!()
            };
            query
        };
        let refused = |reason: &str| ExplorerAnswer::Refused {
            reason: reason.to_owned(),
        };
        assert_eq!(
            query().lookup(&games, &directory, |_, _, _| unreachable!()),
            refused("Connect Lichess in User to use the opening explorer.")
        );
        let grant = br#"{"lichess":{"id":"rook","username":"Rook","token":"fixture-only"}}"#;
        fs::write(&accounts, grant)?;
        for (error, message) in [
            (
                FetchError::RateLimited,
                "Too many requests. Try again later.",
            ),
            (
                FetchError::Unauthorized,
                "Reconnect Lichess in User to use the opening explorer.",
            ),
        ] {
            assert_eq!(
                query().lookup(&games, &directory, |_, _, _| Err(error)),
                refused(message)
            );
        }
        let answer = query().lookup(&games, &directory, |source, fen, token| {
            assert_eq!(source, ExplorerSource::Online);
            assert_eq!(
                fen,
                "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
            );
            assert_eq!(token, "fixture-only");
            Ok(fixture("e2e4"))
        });
        let result = serde_json::to_value(Response::LookupExplorer { answer })?;
        assert_eq!(
            result,
            json!({
                "type":"LookupExplorer",
                "answer":{"type":"Found","counts":{"games":13,"white":7,"draws":2,"black":4},
                "moves":[{"san":"e4","play":{"from":"e2","to":"e4","promotion":null},
                "counts":{"games":6,"white":3,"draws":1,"black":2}}]}
            })
        );
        let disconnected = query().lookup(&games, &directory, |_, _, _| {
            fs::write(&accounts, b"{}").unwrap();
            Ok(fixture("d2d4"))
        });
        assert_eq!(
            disconnected,
            refused("The connected Lichess account changed. Check User.")
        );
        fs::write(&accounts, grant)?;
        let mut play = result["answer"]["moves"][0]["play"].clone();
        play["type"] = json!("PlayMove");
        play["game"] = json!(1);
        let play = serde_json::from_value(play)?;
        let stale = query().lookup(&games, &directory, |_, _, _| {
            let moved = games.games.blocking_lock().answer(play);
            assert_eq!(
                serde_json::to_value(moved).unwrap()["picture"]["place"],
                json!([0])
            );
            Ok(fixture("d2d4"))
        });
        assert_eq!(stale, refused("The board position has changed."));
        assert_eq!(
            query().lookup(&games, &directory, |_, _, _| unreachable!()),
            refused("The board position has changed.")
        );
        fs::remove_dir_all(directory)
    }

    #[test]
    fn explorer_click_cannot_play_a_still_legal_move_after_navigation() {
        let mut games = crate::ipc::Games::default();
        let opened = games.open_pgn("1. e4 e5 *").unwrap();
        let result =
            serde_json::to_value(continuations(&Chess::default(), fixture("d2d4"))).unwrap();
        let mut click = result["moves"][0]["play"].clone();
        click["type"] = json!("PlayMove");
        click["game"] = json!(opened.game);
        click["revision"] = json!(opened.picture.revision);

        // Rust has navigated, but the view still shows the initial position's d4.
        let pending = games.answer(Request::GoTo {
            game: opened.game,
            place: vec![0, 0],
        });
        let after_e5 = serde_json::to_value(pending).unwrap();
        assert_eq!(after_e5["picture"]["place"], json!([0, 0]));
        let answer = games.answer(serde_json::from_value(click.clone()).unwrap());
        let refused = serde_json::to_value(answer).unwrap();
        assert_eq!(refused["picture"]["place"], json!([0, 0]));
        assert_eq!(refused["picture"], after_e5["picture"]);

        click["revision"] = after_e5["picture"]["revision"].clone();
        let accepted = games.answer(serde_json::from_value(click).unwrap());
        assert_eq!(
            serde_json::to_value(accepted).unwrap()["picture"]["place"],
            json!([0, 0, 0])
        );
    }

    #[test]
    fn explorer_uses_board_coordinates_for_castles_and_underpromotions() {
        let position = "4k3/P7/8/8/8/8/8/4K2R w K - 0 1"
            .parse::<Fen>()
            .unwrap()
            .into_position(shakmaty::CastlingMode::Standard)
            .unwrap();
        for (uci, san, play) in [
            (
                "e1h1",
                "O-O",
                json!({"from":"e1","to":"g1","promotion":null}),
            ),
            (
                "a7a8n",
                "a8=N",
                json!({"from":"a7","to":"a8","promotion":"knight"}),
            ),
        ] {
            let result = serde_json::to_value(continuations(&position, fixture(uci))).unwrap();
            assert_eq!(result["moves"][0]["san"], san);
            assert_eq!(result["moves"][0]["play"], play);
        }
    }

    #[test]
    fn explorer_rejects_illegal_and_duplicate_moves() {
        let position = Chess::default();
        assert_eq!(continuations(&position, fixture("e2e5")), None);
        let mut reply = fixture("e2e4");
        reply.moves.extend(fixture("e2e4").moves);
        assert_eq!(continuations(&position, reply), None);
    }
}
