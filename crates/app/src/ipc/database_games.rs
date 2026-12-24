//! Browsing and opening games from a native collection on this device.

use std::collections::HashMap;
use std::io;
use std::num::{NonZeroU64, NonZeroUsize};
use std::ops::RangeInclusive;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use shakmaty::{CastlingMode, Chess, Color, Position, PositionError, Role, fen::Fen, uci::UciMove};
use ts_rs::TS;
use zobrist_core::editor::{GameEditor, Place};
use zobrist_core::game::{Game, MainLine, Move};
use zobrist_store::{Database, GameColumn, GameQuery, pgn_year};

use super::database_collection::{
    database_error, open_comparison, open_database, open_source, request_index,
    with_position_source,
};
use super::{
    FirstStep, GameFileRefusal, GamePicture, GameRow, GameSource, Games, MoveSquares, OpenGame,
    OpenGameAnswer, Promotion, Response, VariationAnswer,
};

/// A filtered and sorted page of a collection, numbered from one.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize, TS)]
pub struct DatabaseGameQuery {
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    extra: Option<HeaderFilters>,
    player: Option<String>,
    event: Option<String>,
    year: Option<String>,
    result: Option<String>,
    sort: DatabaseGameColumn,
    descending: bool,
    #[ts(type = "number")]
    page: NonZeroUsize,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize, TS)]
struct HeaderFilters {
    white: String,
    black: String,
    since: Option<u16>,
    until: Option<u16>,
}

fn year_range(since: Option<u16>, until: Option<u16>) -> io::Result<Option<RangeInclusive<u16>>> {
    if since.is_none() && until.is_none() {
        return Ok(None);
    }
    let years = since.unwrap_or_default()..=until.unwrap_or(u16::MAX);
    if years.is_empty() {
        return Err(io::Error::other(
            "The first year must not be later than the last year.",
        ));
    }
    Ok(Some(years))
}

impl HeaderFilters {
    fn predicate(self) -> io::Result<impl Fn(&zobrist_store::PgnGameRow) -> bool> {
        let years = year_range(self.since, self.until)?;
        let white = self.white.trim().to_lowercase();
        let black = self.black.trim().to_lowercase();
        Ok(move |row: &zobrist_store::PgnGameRow| {
            if !white.is_empty() && !row.white.to_lowercase().contains(&white)
                || !black.is_empty() && !row.black.to_lowercase().contains(&black)
            {
                return false;
            }
            years
                .as_ref()
                .is_none_or(|range| pgn_year(&row.date).is_some_and(|year| range.contains(&year)))
        })
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize, TS)]
enum DatabaseGameColumn {
    Number,
    White,
    Black,
    Result,
    Date,
    Event,
}

impl DatabaseGameQuery {
    pub(super) fn list(self, path: &Path) -> io::Result<Response> {
        let query = GameQuery {
            player: self.player,
            event: self.event,
            year: self.year,
            result: self.result,
            sort: match self.sort {
                DatabaseGameColumn::Number => GameColumn::Number,
                DatabaseGameColumn::White => GameColumn::White,
                DatabaseGameColumn::Black => GameColumn::Black,
                DatabaseGameColumn::Result => GameColumn::Result,
                DatabaseGameColumn::Date => GameColumn::Date,
                DatabaseGameColumn::Event => GameColumn::Event,
            },
            descending: self.descending,
        };
        let first_games = GameQuery {
            descending: query.descending,
            ..GameQuery::default()
        };
        let reads_all_games = self.extra.is_some() || query != first_games;
        let mut database = open_database(path)?;
        let list = match self.extra {
            Some(extra) => database.query_filtered(&query, Some(self.page), extra.predicate()?),
            None => database.query(&query, Some(self.page)),
        }
        .map_err(database_error)?;
        if reads_all_games {
            request_index(path, &database);
        }
        Ok(Response::ListDatabaseGames {
            rows: list.rows.into_iter().map(Into::into).collect(),
            total: list.total,
        })
    }
}

/// A board position and the requested page of examples from a local collection.
#[derive(Clone, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct DatabasePositionQuery {
    game: usize,
    revision: usize,
    /// An independent results list keeps the original position as its board changes.
    #[ts(optional)]
    position_fen: Option<String>,
    path: PathBuf,
    san: Option<String>,
    #[ts(optional)]
    since: Option<u16>,
    #[ts(optional)]
    until: Option<u16>,
    #[ts(type = "number")]
    page: NonZeroUsize,
}

/// A continuation with the editor coordinates for playing it on the board.
#[derive(Debug, PartialEq, Eq, Serialize, TS)]
pub struct DatabaseMove {
    #[serde(flatten)]
    stats: DatabaseMoveStats,
    play: Option<Continuation>,
}

/// One move played at this position, with percentages based on finished games.
#[derive(Debug, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
struct DatabaseMoveStats {
    san: String,
    games: usize,
    white_score: Option<String>,
    draws: Option<String>,
}

impl From<zobrist_store::DatabaseMove> for DatabaseMoveStats {
    fn from(row: zobrist_store::DatabaseMove) -> Self {
        let finished = (row.white_wins + row.draws + row.black_wins) as u128;
        let percent = |half_points: u128| {
            let tenths = (half_points * 500 + finished / 2).checked_div(finished)?;
            Some(if tenths.is_multiple_of(10) {
                format!("{}%", tenths / 10)
            } else {
                format!("{}.{}%", tenths / 10, tenths % 10)
            })
        };
        Self {
            san: row.san,
            games: row.games,
            white_score: percent(2 * row.white_wins as u128 + row.draws as u128),
            draws: percent(2 * row.draws as u128),
        }
    }
}

/// A game and the number of main-line plies before the first matching position.
#[derive(Debug, PartialEq, Eq, Serialize, TS)]
pub struct DatabasePositionGame {
    #[serde(flatten)]
    row: GameRow,
    ply: usize,
}

/// The current board's continuations and a page of games in original order.
#[derive(Debug, PartialEq, Eq, Serialize, TS)]
#[serde(tag = "type")]
pub enum DatabasePositionAnswer {
    /// A completed search, including one with no matches.
    Matches {
        /// All moves played from this position.
        moves: Vec<DatabaseMove>,
        /// The requested page of games.
        rows: Vec<DatabasePositionGame>,
        /// The number of matching games across all pages for the selected move or position.
        total: usize,
    },
    /// The board changed or the collection could not be read.
    Refused {
        /// The message to show beside the board.
        reason: String,
    },
}

pub(super) fn parse_position(text: &str) -> Option<Chess> {
    text.parse::<Fen>()
        .ok()?
        .into_position::<Chess>(CastlingMode::Chess960)
        .or_else(PositionError::ignore_too_much_material)
        .or_else(PositionError::ignore_impossible_check)
        .ok()
}

fn search_position(
    games: &Games,
    game: usize,
    revision: usize,
    position_fen: Option<&str>,
    search: impl FnOnce(&Chess) -> io::Result<Response> + Send + 'static,
    refused: fn(String) -> Response,
) -> FirstStep {
    let changed = move || refused("The board position has changed.".to_owned());
    let current = move |open: &OpenGame| open.position.revision == revision;
    let frozen = position_fen.is_some();
    let position = if let Some(text) = position_fen {
        let Some(position) = parse_position(text) else {
            return FirstStep::Answer(Box::new(refused("Invalid search position.".to_owned())));
        };
        position
    } else {
        let Some(open) = games.open_games.get(&game).filter(|open| current(open)) else {
            return FirstStep::Answer(Box::new(changed()));
        };
        open.editor.position().clone()
    };
    FirstStep::blocking_work(move || {
        let answer = search(&position).unwrap_or_else(|error| refused(error.to_string()));
        move |games: &mut Games| {
            if frozen || games.open_games.get(&game).is_some_and(current) {
                answer
            } else {
                changed()
            }
        }
    })
}

/// The displayed position and the collections assigned to the side to move.
#[derive(Clone, Deserialize, TS)]
pub struct RepertoireQuery {
    game: usize,
    revision: usize,
    paths: Vec<PathBuf>,
}

/// Distinct square pairs. An unavailable source leaves matches from other sources intact.
#[derive(Debug, Default, PartialEq, Eq, Serialize, TS)]
pub struct RepertoireHints {
    moves: Vec<MoveSquares>,
    unavailable: bool,
}

impl RepertoireQuery {
    pub(super) fn search(self, games: &Games) -> FirstStep {
        search_position(
            games,
            self.game,
            self.revision,
            None,
            move |position| {
                let mut hints = RepertoireHints::default();
                for (rank, path) in self.paths.iter().enumerate() {
                    let source = open_source(path, rank).and_then(|database| {
                        database.repertoire_moves(position).map_err(database_error)
                    });
                    let Ok(continuations) = source else {
                        hints.unavailable = true;
                        continue;
                    };
                    for played in continuations {
                        if let Some(squares) = MoveSquares::from_move(played, position.turn())
                            && !hints.moves.contains(&squares)
                        {
                            hints.moves.push(squares);
                        }
                    }
                }
                Ok(Response::RepertoireMoves(hints))
            },
            |_| {
                Response::RepertoireMoves(RepertoireHints {
                    moves: Vec::new(),
                    unavailable: true,
                })
            },
        )
    }
}

impl DatabasePositionQuery {
    pub(super) fn search(self, games: &Games) -> FirstStep {
        search_position(
            games,
            self.game,
            self.revision,
            self.position_fen.as_deref(),
            move |position| {
                let years = year_range(self.since, self.until)?;
                let matches = with_position_source(&self.path, |database| {
                    Database::compare_position_filtered(
                        &[database],
                        position,
                        None,
                        self.san.as_deref(),
                        self.page,
                        years.as_ref(),
                    )
                })?;
                Ok(Response::SearchDatabasePosition {
                    answer: DatabasePositionAnswer::Matches {
                        moves: matches
                            .moves
                            .into_iter()
                            .filter_map(|row| {
                                Some(DatabaseMove {
                                    stats: row.cells.into_iter().next()??.into(),
                                    play: Continuation::from_move(row.played, position.turn()),
                                })
                            })
                            .collect(),
                        rows: matches
                            .rows
                            .into_iter()
                            .map(|game| DatabasePositionGame {
                                row: game.row.into(),
                                ply: game.ply,
                            })
                            .collect(),
                        total: matches.total,
                    },
                })
            },
            |reason| Response::SearchDatabasePosition {
                answer: DatabasePositionAnswer::Refused { reason },
            },
        )
    }
}

/// A comparison in column order. The source and move restrict just the games list.
#[derive(Clone, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseComparisonQuery {
    game: usize,
    revision: usize,
    /// An independent results list keeps the original position as its board changes.
    #[ts(optional)]
    position_fen: Option<String>,
    paths: Vec<PathBuf>,
    source: Option<PathBuf>,
    san: Option<String>,
    #[ts(optional)]
    since: Option<u16>,
    #[ts(optional)]
    until: Option<u16>,
    /// Per-path ranges replace both shared bounds for those sources.
    #[ts(optional)]
    source_years: Option<HashMap<PathBuf, ComparisonYears>>,
    #[ts(type = "number")]
    page: NonZeroUsize,
}

#[derive(Clone, Deserialize, TS)]
struct ComparisonYears {
    #[ts(optional)]
    since: Option<u16>,
    #[ts(optional)]
    until: Option<u16>,
}

/// One continuation, including an editor move when the player can play it.
#[derive(Debug, PartialEq, Eq, Serialize, TS)]
pub struct ComparisonMove {
    san: String,
    play: Option<Continuation>,
    cells: Vec<Option<DatabaseMoveStats>>,
}

#[derive(Debug, PartialEq, Eq, Serialize, TS)]
pub(super) struct Continuation {
    #[serde(flatten)]
    squares: MoveSquares,
    promotion: Option<Promotion>,
}

impl Continuation {
    pub(super) fn from_move(played: Move, turn: Color) -> Option<Self> {
        let Move::Legal(legal) = played else {
            return None;
        };
        Some(Self {
            squares: MoveSquares::from_move(legal, turn)?,
            promotion: match legal.promotion() {
                Some(Role::Knight) => Some(Promotion::Knight),
                Some(Role::Bishop) => Some(Promotion::Bishop),
                Some(Role::Rook) => Some(Promotion::Rook),
                Some(Role::Queen) => Some(Promotion::Queen),
                Some(Role::Pawn | Role::King) | None => None,
            },
        })
    }
}

/// A matching game and the original records from which it can be opened.
#[derive(Debug, PartialEq, Eq, Serialize, TS)]
pub struct ComparisonGame {
    row: GameRow,
    san: Option<String>,
    origins: Vec<GameOrigin>,
    ply: usize,
}

#[derive(Debug, PartialEq, Eq, Serialize, TS)]
struct GameOrigin {
    path: PathBuf,
    #[ts(type = "number")]
    number: u64,
}

/// The current board's continuations in each collection and one page of distinct games.
#[derive(Debug, PartialEq, Eq, Serialize, TS)]
#[serde(tag = "type")]
pub enum DatabaseComparisonAnswer {
    /// A completed comparison, including one with no matches.
    Matches {
        /// Every continuation, with cells in the requested column order.
        moves: Vec<ComparisonMove>,
        /// The requested page of games, including copies in other selected collections.
        rows: Vec<ComparisonGame>,
        /// The number of matching games across all pages after grouping copies.
        total: usize,
    },
    /// The board changed or a collection could not be read.
    Refused {
        /// The message to show beside the board.
        reason: String,
    },
}

impl DatabaseComparisonQuery {
    pub(super) fn search(self, games: &Games) -> FirstStep {
        search_position(
            games,
            self.game,
            self.revision,
            self.position_fen.as_deref(),
            move |position| {
                let invalid = || {
                    io::Error::new(
                        io::ErrorKind::InvalidInput,
                        "Choose distinct collections to compare.",
                    )
                };
                let columns: HashMap<_, _> = self
                    .paths
                    .iter()
                    .enumerate()
                    .map(|(index, path)| (path, index))
                    .collect();
                if columns.is_empty() || columns.len() != self.paths.len() {
                    return Err(invalid());
                }
                let column = |path: &PathBuf| columns.get(path).copied().ok_or_else(invalid);
                let source = self.source.as_ref().map(column).transpose()?;
                let mut years = vec![year_range(self.since, self.until)?; columns.len()];
                for (path, bounds) in self.source_years.unwrap_or_default() {
                    years[column(&path)?] = year_range(bounds.since, bounds.until)?;
                }
                let sources = open_comparison(&self.paths)?;
                let matches = Database::compare_position_by_source(
                    &sources,
                    position,
                    source,
                    self.san.as_deref(),
                    self.page,
                    |index| years[index].as_ref(),
                )
                .map_err(database_error)?;
                for (path, database) in self.paths.iter().zip(&sources) {
                    request_index(path, database);
                }
                Ok(Response::CompareDatabasePosition {
                    answer: DatabaseComparisonAnswer::Matches {
                        moves: matches
                            .moves
                            .into_iter()
                            .map(|row| ComparisonMove {
                                san: row.san,
                                play: Continuation::from_move(row.played, position.turn()),
                                cells: row
                                    .cells
                                    .into_iter()
                                    .map(|cell| cell.map(Into::into))
                                    .collect(),
                            })
                            .collect(),
                        rows: matches
                            .rows
                            .into_iter()
                            .map(|game| ComparisonGame {
                                row: game.row.into(),
                                san: game.san,
                                origins: game
                                    .origins
                                    .into_iter()
                                    .map(|(index, number)| GameOrigin {
                                        path: self.paths[index].clone(),
                                        number,
                                    })
                                    .collect(),
                                ply: game.ply,
                            })
                            .collect(),
                        total: matches.total,
                    },
                })
            },
            |reason| Response::CompareDatabasePosition {
                answer: DatabaseComparisonAnswer::Refused { reason },
            },
        )
    }
}

/// A native game number, optionally at a position found by a board search.
#[derive(Clone, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseGameTarget {
    path: PathBuf,
    #[ts(type = "number")]
    number: NonZeroU64,
    #[ts(optional)]
    ply: Option<usize>,
    #[ts(optional)]
    expected_fen: Option<String>,
    #[ts(optional)]
    continuation: Option<DatabaseContinuation>,
}

/// The first match stays fixed when a preview opens at a different ply.
#[derive(Clone, Deserialize, TS)]
struct DatabaseContinuation {
    fen: String,
    ply: usize,
    san: String,
}

impl DatabaseGameTarget {
    fn read(&self) -> Result<(OpenGame, Box<GamePicture>), OpenGameAnswer> {
        let resolved = self
            .path
            .canonicalize()
            .map_err(|error| OpenGameAnswer::Refusal {
                reason: GameFileRefusal::CannotRead,
                system: Some(error.to_string()),
            })?;
        // The catalog evicts readers by the registered path. Resolve aliases only for source protection.
        let (stored, identity) = open_database(&self.path)
            .and_then(|mut database| {
                let identity = database.file_identity()?;
                let game = database.game(self.number).map_err(database_error)?;
                request_index(&self.path, &database);
                Ok(game.map(|game| (game, identity)))
            })
            .map_err(|error| OpenGameAnswer::Refusal {
                reason: GameFileRefusal::CannotRead,
                system: Some(error.to_string()),
            })?
            .ok_or(OpenGameAnswer::Refusal {
                reason: GameFileRefusal::NoSuchGame,
                system: None,
            })?;
        if self.path.canonicalize().as_ref().ok() != Some(&resolved) {
            return Err(OpenGameAnswer::Refusal {
                reason: GameFileRefusal::FileChanged,
                system: Some("The database location changed while opening the game.".to_owned()),
            });
        }
        let changed = || OpenGameAnswer::Refusal {
            reason: if self.expected_fen.is_some() {
                GameFileRefusal::FileChanged
            } else {
                GameFileRefusal::CannotRead
            },
            system: Some("The game no longer reaches that position.".to_owned()),
        };
        if let Some(selected) = &self.continuation {
            let position = parse_position(&selected.fen).ok_or_else(changed)?;
            if !selected.holds(&stored, &position) {
                return Err(OpenGameAnswer::Refusal {
                    reason: GameFileRefusal::FileChanged,
                    system: Some(
                        "The game no longer matches the selected continuation.".to_owned(),
                    ),
                });
            }
        }
        let mut editor = GameEditor::new(stored);
        if let Some(ply) = self.ply.filter(|ply| *ply > 0) {
            // Bound the allocation by the stored line, even for an invalid IPC request.
            let present = matches!(
                editor.game().main_line(),
                MainLine::Moves(line) if line.nodes().nth(ply - 1).is_some()
            );
            if !present || editor.go_to(Place(vec![0; ply])).is_err() {
                return Err(changed());
            }
        }
        if let Some(text) = &self.expected_fen {
            let expected = parse_position(text).ok_or_else(changed)?;
            if editor.position() != &expected {
                return Err(changed());
            }
        }
        let source =
            GameSource::database_copy(editor.game().clone(), self.path.clone(), resolved, identity);
        let open = OpenGame::new(editor, source);
        let picture = Box::new(open.picture());
        Ok((open, picture))
    }

    pub(super) fn open(self) -> FirstStep {
        FirstStep::blocking_work(move || {
            let read = self.read();
            move |games: &mut Games| Response::OpenDatabaseGame {
                answer: match read {
                    Ok((open, picture)) => OpenGameAnswer::Game {
                        game: games.insert(open),
                        picture,
                    },
                    Err(refusal) => refusal,
                },
            }
        })
    }
}

impl DatabaseContinuation {
    /// Whether the main line first reaches the position at this ply and plays this move there.
    fn holds(&self, game: &Game, position: &Chess) -> bool {
        game.steps()
            .enumerate()
            .find(|(_, step)| step.position_before() == position)
            .is_some_and(|(ply, step)| ply == self.ply && step.notation().to_string() == self.san)
    }
}

/// Main-line moves of a previewed game, to add to the open game as one variation.
#[derive(Clone, Deserialize, TS)]
pub struct DatabaseVariation {
    /// The open board that receives the moves.
    game: usize,
    /// The position revision that the board displayed when the game was found.
    revision: usize,
    /// The collection that holds the previewed game.
    path: PathBuf,
    /// The original game number.
    #[ts(type = "number")]
    number: NonZeroU64,
    /// The searched board position, the ply of its first match and the move selected there.
    continuation: DatabaseContinuation,
    /// The previewed moves in SAN, from the first match through the last move to copy.
    moves: Vec<String>,
}

impl DatabaseVariation {
    /// The previewed moves, unless the stored game no longer plays each of them.
    fn read(&self, position: &Chess) -> Option<Vec<UciMove>> {
        let stored = open_database(&self.path).ok()?.game(self.number).ok()??;
        if !self.continuation.holds(&stored, position) {
            return None;
        }
        let mode = stored.start_position().castles().mode();
        let mut line = stored.steps().skip(self.continuation.ply);
        self.moves
            .iter()
            .map(|san| {
                let step = line.next()?;
                match step.node().played() {
                    Move::Legal(chess_move) if step.notation().to_string() == *san => {
                        Some(UciMove::from_move(chess_move, mode))
                    }
                    Move::Legal(_) | Move::Null => None,
                }
            })
            .collect()
    }

    pub(super) fn insert(self, games: &Games) -> FirstStep {
        let game = self.game;
        let revision = self.revision;
        let current = move |open: &OpenGame, position: &Chess| {
            open.position.revision == revision && open.editor.position() == position
        };
        let position = parse_position(&self.continuation.fen).filter(|position| {
            !self.moves.is_empty()
                && games
                    .open_games
                    .get(&game)
                    .is_some_and(|open| current(open, position))
        });
        let Some(position) = position else {
            return FirstStep::Answer(Box::new(Response::AddDatabaseVariation {
                answer: VariationAnswer::Refused,
            }));
        };
        FirstStep::blocking_work(move || {
            let moves = self.read(&position);
            move |games: &mut Games| {
                // The board may have moved while the collection was read.
                let open = games
                    .open_games
                    .get_mut(&game)
                    .filter(|open| current(open, &position));
                Response::AddDatabaseVariation {
                    answer: moves
                        .zip(open)
                        .map_or(VariationAnswer::Refused, |(moves, open)| {
                            VariationAnswer::insert(open, &moves)
                        }),
                }
            }
        })
    }
}

#[cfg(test)]
mod tests {
    use std::time::{Duration, Instant};
    use std::{env, fs, process, thread};

    use serde_json::json;
    use shakmaty::Outcome;
    use zobrist_core::game::GameBuilder;
    use zobrist_store::{DatabaseWriter, import_pgn, position_index_path};

    use super::*;
    use crate::ipc::{Request, SaveHistory};

    #[test]
    fn searches_the_displayed_revision_and_refreshes_a_replaced_collection() -> io::Result<()> {
        let directory = env::temp_dir().join(format!("zobrist-moves-{}", process::id()));
        fs::create_dir(&directory)?;
        let source = directory.join("line.pgn");
        let path = directory.join("Club.zobrist");
        let replacement = directory.join("Other.zobrist");
        for (file, line) in [(&path, "1. e4 e5"), (&replacement, "1. d4 d5")] {
            fs::write(&source, format!("[Result \"*\"]\n\n{line} *\n"))?;
            import_pgn(&source, file, |_| Ok(())).unwrap();
        }
        let mut games = Games::default();
        let game = games.open_pgn("[Result \"*\"]\n\n1. e4 *").unwrap().game;
        let search = |revision| -> Request {
            serde_json::from_value(json!({
                "type": "SearchDatabasePosition", "game": game, "revision": revision, "path": path, "page": 1
            }))
            .unwrap()
        };
        let FirstStep::BlockingWork(work) = games.begin(search(0), &SaveHistory::Disabled) else {
            return Err(io::Error::other("The search held the board lock"));
        };
        let finish = work();
        assert_eq!(
            json!(games.answer(Request::GoTo {
                game,
                place: vec![0]
            }))["picture"]["revision"],
            1
        );
        let changed = json!({"type": "SearchDatabasePosition", "answer": {
            "type": "Refused", "reason": "The board position has changed."
        }});
        assert_eq!(json!(finish(&mut games)), changed);
        assert_eq!(json!(games.answer(search(0))), changed);
        assert_eq!(
            json!(games.answer(search(1))),
            json!({"type": "SearchDatabasePosition",
            "answer": {"type": "Matches", "total": 1, "moves": [
                {"san":"e5","games":1,"whiteScore":null,"draws":null,
                 "play":{"from":"e7","to":"e5","promotion":null}}
            ],"rows":[{"number":1,"white":"?","black":"?","result":"*","date":"?","event":"?","ply":1}]}})
        );
        fs::rename(&replacement, &path)?;
        assert_eq!(
            json!(games.answer(search(1))),
            json!({"type": "SearchDatabasePosition",
            "answer": {"type": "Matches", "total": 0, "moves": [], "rows": []}})
        );
        fs::remove_file(&path)?;
        assert_eq!(
            json!(games.answer(search(1))),
            json!({"type": "SearchDatabasePosition",
            "answer": {"type": "Refused", "reason": "File unavailable"}})
        );
        fs::remove_dir_all(directory)
    }

    fn large_collection(path: &Path) -> io::Result<()> {
        let mut writer = DatabaseWriter::create(path)?;
        let game = GameBuilder::new(Vec::new(), Chess::new()).finish(Outcome::Unknown);
        for _ in 0..50_000 {
            writer.push(&game)?;
        }
        writer.finish()
    }

    /// Repeats the work until these collections have an index, since only one is written at a time.
    fn repeat_until_indexed(paths: &[PathBuf], mut work: impl FnMut()) -> io::Result<()> {
        let started = Instant::now();
        let missing = || {
            let index = |path: &PathBuf| position_index_path(path).exists();
            !paths.iter().all(index) && started.elapsed() < Duration::from_mins(1)
        };
        while missing() {
            work();
            thread::sleep(Duration::from_millis(10));
        }
        for path in paths {
            let mut database = Database::open(path).unwrap();
            assert!(database.use_position_index(&position_index_path(path))?);
        }
        Ok(())
    }

    #[test]
    fn comparing_collections_prepares_the_indexes_of_the_large_ones() -> io::Result<()> {
        let directory = tempfile::tempdir()?;
        let paths = ["1", "2", "3", "4", "5"].map(|name| directory.path().join(name));
        for path in &paths[1..4] {
            DatabaseWriter::create(path)?.finish()?;
        }
        // More sources than the app keeps open.
        let large = [paths[0].clone(), paths[4].clone()];
        for path in &large {
            large_collection(path)?;
        }
        let mut games = Games::default();
        let game = games.open_pgn("*").unwrap().game;
        let mut compare = || {
            json!(
                games.answer(
                    serde_json::from_value(json!({
                        "type": "CompareDatabasePosition", "game": game, "revision": 0,
                        "paths": paths, "source": null, "san": null, "page": 1
                    }))
                    .unwrap()
                )
            )
        };
        let expected = compare();
        assert_eq!(expected["answer"]["total"], 100_000);
        repeat_until_indexed(&large, || assert_eq!(compare(), expected))
    }

    #[test]
    fn filtering_a_list_or_opening_a_game_prepares_the_index() -> io::Result<()> {
        let directory = tempfile::tempdir()?;
        let [filtered, opened] = ["filtered", "opened"].map(|name| directory.path().join(name));
        large_collection(&filtered)?;
        large_collection(&opened)?;
        repeat_until_indexed(std::slice::from_ref(&filtered), || {
            let query: DatabaseGameQuery = serde_json::from_value(json!({
                "player": null, "event": null, "year": null, "result": "*",
                "sort": "Number", "descending": false, "page": 500
            }))
            .unwrap();
            let Response::ListDatabaseGames { rows, total } = query.list(&filtered).unwrap() else {
                unreachable!("a list answers with a list");
            };
            assert_eq!((rows.len(), total), (100, 50_000));
        })?;
        repeat_until_indexed(std::slice::from_ref(&opened), || {
            let target = json!({"path": opened, "number": 50_000});
            let target: DatabaseGameTarget = serde_json::from_value(target).unwrap();
            assert!(target.read().is_ok());
        })
    }

    #[test]
    fn a_board_that_moves_while_the_collection_is_read_keeps_its_notation() -> io::Result<()> {
        let directory = env::temp_dir().join(format!("zobrist-variation-{}", process::id()));
        fs::create_dir(&directory)?;
        let source = directory.join("line.pgn");
        let path = directory.join("Club.zobrist");
        fs::write(&source, "1. e4 e5 2. Nf3 *\n")?;
        import_pgn(&source, &path, |_| Ok(())).unwrap();
        let mut games = Games::default();
        let game = games.open_pgn("1. e4 *").unwrap().game;
        let insert = |revision| -> Request {
            serde_json::from_value(json!({
                "type": "AddDatabaseVariation", "game": game, "revision": revision, "path": path,
                "number": 1, "moves": ["e4", "e5", "Nf3"], "continuation": {
                    "fen": "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
                    "ply": 0, "san": "e4"
                }
            }))
            .unwrap()
        };
        let FirstStep::BlockingWork(work) = games.begin(insert(0), &SaveHistory::Disabled) else {
            return Err(io::Error::other("The insertion held the board lock"));
        };
        let finish = work();
        let walk = |games: &mut Games, place| json!(games.answer(Request::GoTo { game, place }));
        assert_eq!(walk(&mut games, vec![0])["picture"]["revision"], 1);
        assert_eq!(
            json!(finish(&mut games)),
            json!({"type": "AddDatabaseVariation", "answer": {"type": "Refused"}})
        );
        assert_eq!(walk(&mut games, vec![])["picture"]["editRevision"], 0);
        // The stored game starts with the move on the board, so only its continuation is new.
        assert_eq!(json!(games.answer(insert(2)))["answer"]["type"], "Added");
        assert_eq!(
            json!(games.answer(Request::GamePgn { game }))["text"],
            "1. e4 e5 2. Nf3 *\n"
        );
        fs::remove_dir_all(directory)
    }
}
