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
use zobrist_store::{
    Database, GameColumn, GameQuery, NameColumn, NameKind, NameQuery, SearchText, pgn_rating,
    pgn_year,
};

use super::database_collection::{
    database_error, open_comparison, open_database, open_source, with_position_source,
};
use super::{
    FirstStep, GameFileRefusal, GamePicture, GameRow, GameSource, Games, MoveSquares, OpenGame,
    OpenGameAnswer, Promotion, Response, VariationAnswer,
};

/// A filtered and sorted page of a collection, numbered from one.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize, TS)]
#[serde(from = "SavedQuery")]
pub struct DatabaseGameQuery {
    /// Part of the name on either side.
    player: Option<String>,
    event: Option<String>,
    extra: HeaderFilters,
    sort: DatabaseGameColumn,
    descending: bool,
    #[ts(type = "number")]
    page: NonZeroUsize,
}

/// A query as the view sends it or as any version saved it. Earlier versions wrote one exact year
/// and one result beside the other filters.
#[derive(Deserialize)]
struct SavedQuery {
    player: Option<String>,
    event: Option<String>,
    #[serde(default)]
    extra: HeaderFilters,
    year: Option<String>,
    result: Option<String>,
    sort: DatabaseGameColumn,
    descending: bool,
    page: NonZeroUsize,
}

impl From<SavedQuery> for DatabaseGameQuery {
    fn from(saved: SavedQuery) -> Self {
        let mut extra = saved.extra;
        if let Some(year) = saved.year.and_then(|year| year.parse().ok()) {
            extra.since = Some(extra.since.map_or(year, |since| since.max(year)));
            extra.until = Some(extra.until.map_or(year, |until| until.min(year)));
        }
        extra.results.extend(saved.result);
        Self {
            player: saved.player,
            event: saved.event,
            extra,
            sort: saved.sort,
            descending: saved.descending,
            page: saved.page,
        }
    }
}

/// The filters beside player and event. Empty ones match every game.
#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize, Serialize, TS)]
#[serde(default)]
struct HeaderFilters {
    /// Whole names chosen in the list of players. Each of them plays in the game.
    players: Vec<String>,
    /// The whole event name chosen in the list of tournaments.
    tournament: Option<String>,
    /// Part of the name on the other side of the player.
    opponent: String,
    white: String,
    black: String,
    since: Option<u16>,
    until: Option<u16>,
    /// The first ECO code or the start of one.
    eco_from: String,
    /// The last ECO code or the start of one.
    eco_through: String,
    elo_from: Option<u16>,
    elo_through: Option<u16>,
    elo_of: RatedPlayers,
    /// Any of these result markers.
    results: Vec<String>,
}

/// Whose rating must lie in the range. A missing rating never does.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize, TS)]
enum RatedPlayers {
    #[default]
    Both,
    One,
    Average,
}

fn closed_range(
    from: Option<u16>,
    through: Option<u16>,
    refusal: &str,
) -> io::Result<Option<RangeInclusive<u16>>> {
    if from.is_none() && through.is_none() {
        return Ok(None);
    }
    let range = from.unwrap_or_default()..=through.unwrap_or(u16::MAX);
    if range.is_empty() {
        return Err(io::Error::other(refusal));
    }
    Ok(Some(range))
}

fn year_range(since: Option<u16>, until: Option<u16>) -> io::Result<Option<RangeInclusive<u16>>> {
    closed_range(
        since,
        until,
        "The first year must not be later than the last year.",
    )
}

/// The place of an ECO code between A00 and E99.
fn eco_place(code: &str) -> Option<u16> {
    let &[letter, tens, ones] = code.as_bytes() else {
        return None;
    };
    let letter = letter.to_ascii_uppercase();
    (matches!(letter, b'A'..=b'E') && tens.is_ascii_digit() && ones.is_ascii_digit()).then(|| {
        u16::from(letter - b'A') * 100 + u16::from(tens - b'0') * 10 + u16::from(ones - b'0')
    })
}

/// Reads one end of a range of ECO codes. The digit completes a shorter code.
fn eco_bound(code: &str, digit: char) -> io::Result<Option<u16>> {
    let code = code.trim();
    if code.is_empty() {
        return Ok(None);
    }
    let mut complete = code.to_owned();
    complete.extend(std::iter::repeat_n(
        digit,
        3_usize.saturating_sub(code.len()),
    ));
    eco_place(&complete)
        .map(Some)
        .ok_or_else(|| io::Error::other("Enter ECO codes from A00 to E99."))
}

impl HeaderFilters {
    fn predicate(
        self,
        player: &str,
        event: &str,
    ) -> io::Result<impl Fn(&zobrist_store::PgnGameRow) -> bool + use<>> {
        let years = year_range(self.since, self.until)?;
        let codes = closed_range(
            eco_bound(&self.eco_from, '0')?,
            eco_bound(&self.eco_through, '9')?,
            "The first ECO code must not be later than the last code.",
        )?;
        let ratings = closed_range(
            self.elo_from,
            self.elo_through,
            "The lowest Elo must not be above the highest Elo.",
        )?;
        let [player, event, opponent, white, black] =
            [player, event, &self.opponent, &self.white, &self.black]
                .map(|text| SearchText::new(text.trim()));
        Ok(move |row: &zobrist_store::PgnGameRow| {
            let rating = |elo: &Option<String>| elo.as_deref().and_then(pgn_rating);
            white.is_in(&row.white)
                && black.is_in(&row.black)
                && event.is_in(&row.event)
                && (player.is_in(&row.white) && opponent.is_in(&row.black)
                    || player.is_in(&row.black) && opponent.is_in(&row.white))
                && self
                    .players
                    .iter()
                    .all(|name| row.white == *name || row.black == *name)
                && self
                    .tournament
                    .as_ref()
                    .is_none_or(|name| row.event == *name)
                && years.as_ref().is_none_or(|years| {
                    pgn_year(&row.date).is_some_and(|year| years.contains(&year))
                })
                && codes.as_ref().is_none_or(|codes| {
                    // A code can carry a variation of its own, as in B90/05.
                    let code = row.eco.as_deref().and_then(|code| code.trim().get(..3));
                    code.and_then(eco_place)
                        .is_some_and(|place| codes.contains(&place))
                })
                && ratings.as_ref().is_none_or(|range| {
                    let (white, black) = (rating(&row.white_elo), rating(&row.black_elo));
                    let fits = |elo: Option<u16>| elo.is_some_and(|elo| range.contains(&elo));
                    match self.elo_of {
                        RatedPlayers::Both => fits(white) && fits(black),
                        RatedPlayers::One => fits(white) || fits(black),
                        RatedPlayers::Average => {
                            fits(white.zip(black).map(|(white, black)| white.midpoint(black)))
                        }
                    }
                })
                && (self.results.is_empty() || self.results.contains(&row.result))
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
        let extra = &self.extra;
        let texts = |texts: &[&str]| {
            let texts = texts.iter().map(|text| text.trim());
            let texts = texts.filter(|text| !text.is_empty());
            texts.map(str::to_owned).collect::<Vec<_>>()
        };
        let player = self.player.as_deref().unwrap_or_default();
        let mut players = texts(&[player, &extra.opponent, &extra.white, &extra.black]);
        players.extend(extra.players.iter().cloned());
        let mut events = texts(&[self.event.as_deref().unwrap_or_default()]);
        events.extend(extra.tournament.clone());
        // The store finds these games without reading the rows of most others.
        let query = GameQuery {
            players,
            events,
            years: year_range(extra.since, extra.until)?,
            results: extra.results.clone(),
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
        let mut database = open_database(path)?;
        let known_to_store = HeaderFilters {
            since: extra.since,
            until: extra.until,
            results: extra.results.clone(),
            ..HeaderFilters::default()
        };
        let list = if *extra == known_to_store {
            database.query(&query, Some(self.page))
        } else {
            let page = self.page;
            database.query_filtered(&query, Some(page), self.predicate()?)
        }
        .map_err(database_error)?;
        Ok(Response::ListDatabaseGames {
            rows: list.rows.into_iter().map(Into::into).collect(),
            total: list.total,
        })
    }

    fn predicate(self) -> io::Result<impl Fn(&zobrist_store::PgnGameRow) -> bool + use<>> {
        self.extra.predicate(
            self.player.as_deref().unwrap_or_default(),
            self.event.as_deref().unwrap_or_default(),
        )
    }
}

/// A sorted page of the players or tournaments of a collection, numbered from one.
#[derive(Clone, Deserialize, TS)]
pub struct DatabaseNameQuery {
    /// Only the games that match these filters count. Their order and page have no effect.
    games: DatabaseGameQuery,
    of: DatabaseNames,
    /// Part of the name.
    find: String,
    sort: DatabaseNameColumn,
    descending: bool,
    #[ts(type = "number")]
    page: NonZeroUsize,
}

#[derive(Clone, Copy, Deserialize, TS)]
enum DatabaseNames {
    Players,
    Tournaments,
}

#[derive(Clone, Copy, Deserialize, TS)]
enum DatabaseNameColumn {
    Name,
    Games,
    Score,
    Elo,
    Years,
}

/// One player or tournament.
#[derive(Debug, PartialEq, Eq, Serialize, TS)]
pub struct DatabaseNameRow {
    name: String,
    games: usize,
    /// The points in finished games as a percentage. White's points in a tournament.
    score: Option<String>,
    /// The highest rating of a player or the average rating in a tournament.
    elo: Option<u16>,
    /// The first and last year.
    years: Option<(u16, u16)>,
}

impl DatabaseNameQuery {
    pub(super) fn list(self, path: &Path) -> io::Result<Response> {
        let query = NameQuery {
            kind: match self.of {
                DatabaseNames::Players => NameKind::Player,
                DatabaseNames::Tournaments => NameKind::Event,
            },
            find: self.find.trim().to_owned(),
            sort: match self.sort {
                DatabaseNameColumn::Name => NameColumn::Name,
                DatabaseNameColumn::Games => NameColumn::Games,
                DatabaseNameColumn::Score => NameColumn::Score,
                DatabaseNameColumn::Elo => NameColumn::Elo,
                DatabaseNameColumn::Years => NameColumn::Years,
            },
            descending: self.descending,
        };
        let list = open_database(path)?
            .names(&query, self.page, self.games.predicate()?)
            .map_err(database_error)?;
        let rows = list.rows.into_iter().map(|row| DatabaseNameRow {
            score: percent(row.half_points, row.finished),
            name: row.name,
            games: row.games,
            elo: row.elo,
            years: row.years,
        });
        Ok(Response::ListDatabaseNames {
            rows: rows.collect(),
            total: list.total,
        })
    }
}

/// The share of points in finished games, rounded to a tenth of a percent.
fn percent(half_points: usize, finished: usize) -> Option<String> {
    let finished = finished as u128;
    let tenths = (half_points as u128 * 500 + finished / 2).checked_div(finished)?;
    Some(if tenths.is_multiple_of(10) {
        format!("{}%", tenths / 10)
    } else {
        format!("{}.{}%", tenths / 10, tenths % 10)
    })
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
        let finished = row.white_wins + row.draws + row.black_wins;
        Self {
            san: row.san,
            games: row.games,
            white_score: percent(2 * row.white_wins + row.draws, finished),
            draws: percent(2 * row.draws, finished),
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
    use std::{env, fs, process};

    use serde_json::json;
    use zobrist_store::import_pgn;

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

    /// The numbers of the games that a query lists, or the message of its refusal.
    fn listed(path: &Path, filters: &serde_json::Value) -> serde_json::Value {
        let mut query = json!({"sort": "Number", "descending": false, "page": 1});
        for (name, value) in filters.as_object().unwrap() {
            query[name] = value.clone();
        }
        let query: DatabaseGameQuery = serde_json::from_value(query).unwrap();
        match query.list(path) {
            Ok(answer) => json!(answer)["rows"]
                .as_array()
                .unwrap()
                .iter()
                .map(|row| row["number"].clone())
                .collect(),
            Err(error) => json!(error.to_string()),
        }
    }

    #[test]
    fn every_filter_of_the_window_selects_its_games() -> io::Result<()> {
        let directory = tempfile::tempdir()?;
        let source = directory.path().join("games.pgn");
        let path = directory.path().join("Club.zobrist");
        let game = |white, black, year, result, tags| {
            format!(
                "[White \"{white}\"]\n[Black \"{black}\"]\n[Date \"{year}.??.??\"]\n[Result \"{result}\"]\n{tags}\n1. e4 {result}\n\n"
            )
        };
        let rated = |eco, white, black| {
            format!("[ECO \"{eco}\"]\n[WhiteElo \"{white}\"]\n[BlackElo \"{black}\"]\n")
        };
        let games = [
            game("Ada", "Ben", "1990", "1-0", rated("B90", "2600", "2500")),
            game("Ben", "Ada", "2000", "0-1", rated("C99/05", "2700", "2400")),
            game("Ada", "Cora", "2000", "1/2-1/2", rated("b89", "2400", "0")),
            game("Cora", "Ben", "????", "*", String::new()),
        ];
        fs::write(&source, games.concat())?;
        import_pgn(&source, &path, |_| Ok(())).unwrap();
        let eco = "Enter ECO codes from A00 to E99.";
        for (filters, expected) in [
            (json!({}), json!([1, 2, 3, 4])),
            (json!({"player": " ada "}), json!([1, 2, 3])),
            (json!({"extra": {"opponent": "ben"}}), json!([1, 2, 4])),
            (
                json!({"player": "ADA", "extra": {"opponent": " ben"}}),
                json!([1, 2]),
            ),
            (
                json!({"player": "Ada", "extra": {"opponent": "Ada"}}),
                json!([]),
            ),
            (
                json!({"player": "Ben", "extra": {"white": "Ada"}}),
                json!([1]),
            ),
            (
                json!({"extra": {"since": 1991, "until": 2000}}),
                json!([2, 3]),
            ),
            (json!({"extra": {"results": ["1-0", "0-1"]}}), json!([1, 2])),
            (json!({"extra": {"results": ["*"]}}), json!([4])),
            (
                json!({"extra": {"eco_from": "B9", "eco_through": "c"}}),
                json!([1, 2]),
            ),
            (json!({"extra": {"eco_through": "B89"}}), json!([3])),
            (json!({"extra": {"eco_from": "F"}}), json!(eco)),
            (json!({"extra": {"eco_from": "B900"}}), json!(eco)),
            (json!({"extra": {"eco_through": "9"}}), json!(eco)),
            (
                json!({"extra": {"eco_from": "C", "eco_through": "B"}}),
                json!("The first ECO code must not be later than the last code."),
            ),
            (json!({"extra": {"elo_from": 2500}}), json!([1])),
            (
                json!({"extra": {"elo_from": 2500, "elo_of": "One"}}),
                json!([1, 2]),
            ),
            (
                json!({"extra": {"elo_through": 2400, "elo_of": "One"}}),
                json!([2, 3]),
            ),
            (
                json!({"extra": {"elo_from": 2550, "elo_through": 2550, "elo_of": "Average"}}),
                json!([1, 2]),
            ),
            (
                json!({"extra": {"elo_through": 4000, "elo_of": "Average"}}),
                json!([1, 2]),
            ),
            (
                json!({"extra": {"elo_from": 2500, "elo_through": 2400}}),
                json!("The lowest Elo must not be above the highest Elo."),
            ),
            (
                json!({"extra": {"since": 2001, "until": 2000}}),
                json!("The first year must not be later than the last year."),
            ),
        ] {
            assert_eq!(listed(&path, &filters), expected, "{filters}");
        }
        Ok(())
    }

    const CLUB: &str = r#"[Event "Harbor Open"]
[White "Ada"]
[Black "Ben"]
[Date "1990.??.??"]
[Result "1-0"]
[WhiteElo "2600"]
[BlackElo "2501"]

1. e4 1-0

[Event "Harbor Open"]
[White "Cora"]
[Black "Ada"]
[Date "2001.05.01"]
[Result "1/2-1/2"]
[WhiteElo "2400"]
[BlackElo "2650"]

1. e4 1/2-1/2

[Event "?"]
[White "Ben"]
[Black "Ada"]
[Date "????.??.??"]
[Result "1-0"]

1. e4 1-0

[Event "Spring Cup"]
[White "Dan"]
[Black "?"]
[Date "2003.??.??"]
[Result "*"]

1. e4 *
"#;

    #[test]
    fn a_chosen_name_matches_only_as_a_whole() -> io::Result<()> {
        let directory = tempfile::tempdir()?;
        let source = directory.path().join("games.pgn");
        let path = directory.path().join("Club.zobrist");
        fs::write(&source, CLUB)?;
        import_pgn(&source, &path, |_| Ok(())).unwrap();
        for (filters, expected) in [
            (json!({"event": "harbor"}), json!([1, 2])),
            (json!({"extra": {"players": ["Ben"]}}), json!([1, 3])),
            (json!({"extra": {"players": ["Ben", "Ada"]}}), json!([1, 3])),
            (json!({"extra": {"players": ["Ben", "Cora"]}}), json!([])),
            (json!({"extra": {"players": ["Be"]}}), json!([])),
            (
                json!({"player": "c", "extra": {"players": ["Ada"]}}),
                json!([2]),
            ),
            (
                json!({"extra": {"tournament": "Harbor Open"}}),
                json!([1, 2]),
            ),
            (json!({"extra": {"tournament": "Harbor"}}), json!([])),
        ] {
            assert_eq!(listed(&path, &filters), expected, "{filters}");
        }
        Ok(())
    }

    #[test]
    fn filters_for_part_of_a_name_ignore_accents_but_a_chosen_name_does_not() -> io::Result<()> {
        let directory = tempfile::tempdir()?;
        let source = directory.path().join("games.pgn");
        let path = directory.path().join("Club.zobrist");
        fs::write(
            &source,
            "[Event \"Kraków Open\"]\n[White \"Müller\"]\n[Black \"Sørensen\"]\n\n1. e4 *\n\n\
             [Event \"Krakow Open\"]\n[White \"Muller\"]\n[Black \"Łukasz\"]\n\n1. e4 *\n",
        )?;
        import_pgn(&source, &path, |_| Ok(())).unwrap();
        for (filters, expected) in [
            (json!({"player": " muller "}), json!([1, 2])),
            (json!({"player": "MÜLLER"}), json!([1, 2])),
            (json!({"event": "krakow"}), json!([1, 2])),
            (
                json!({"player": "muller", "extra": {"opponent": "sorensen"}}),
                json!([1]),
            ),
            (json!({"extra": {"white": "muller"}}), json!([1, 2])),
            (json!({"extra": {"black": "lukasz"}}), json!([2])),
            (json!({"extra": {"players": ["Muller"]}}), json!([2])),
            (json!({"extra": {"tournament": "Kraków Open"}}), json!([1])),
        ] {
            assert_eq!(listed(&path, &filters), expected, "{filters}");
        }
        Ok(())
    }

    #[test]
    fn players_and_tournaments_add_up_the_games_that_match_the_filters() -> io::Result<()> {
        let directory = tempfile::tempdir()?;
        let source = directory.path().join("games.pgn");
        let path = directory.path().join("Club.zobrist");
        fs::write(&source, CLUB)?;
        import_pgn(&source, &path, |_| Ok(())).unwrap();
        let list = |of, sort, descending, find, page, filters: serde_json::Value| {
            let mut games = json!({"sort": "Number", "descending": false, "page": 1});
            games["extra"] = filters;
            let query: DatabaseNameQuery = serde_json::from_value(json!({
                "games": games, "of": of, "find": find,
                "sort": sort, "descending": descending, "page": page,
            }))
            .unwrap();
            query.list(&path).map(|answer| json!(answer))
        };
        let names = |of, sort, descending| -> io::Result<serde_json::Value> {
            Ok(list(of, sort, descending, "", 1, json!({}))?["rows"]
                .as_array()
                .unwrap()
                .iter()
                .map(|row| row["name"].clone())
                .collect())
        };
        assert_eq!(
            list("Players", "Games", true, "", 1, json!({}))?,
            json!({"type": "ListDatabaseNames", "total": 4, "rows": [
                {"name": "Ada", "games": 3, "score": "50%", "elo": 2650, "years": [1990, 2001]},
                {"name": "Ben", "games": 2, "score": "50%", "elo": 2501, "years": [1990, 1990]},
                {"name": "Cora", "games": 1, "score": "50%", "elo": 2400, "years": [2001, 2001]},
                {"name": "Dan", "games": 1, "score": null, "elo": null, "years": [2003, 2003]},
            ]})
        );
        assert_eq!(
            list("Tournaments", "Name", false, "", 1, json!({}))?,
            json!({"type": "ListDatabaseNames", "total": 2, "rows": [
                {"name": "Harbor Open", "games": 2, "score": "75%", "elo": 2538, "years": [1990, 2001]},
                {"name": "Spring Cup", "games": 1, "score": null, "elo": null, "years": [2003, 2003]},
            ]})
        );
        assert_eq!(
            list(
                "Players",
                "Score",
                true,
                " A",
                1,
                json!({"results": ["1-0"], "until": 1995})
            )?["rows"],
            json!([
                {"name": "Ada", "games": 1, "score": "100%", "elo": 2600, "years": [1990, 1990]}
            ])
        );
        assert_eq!(
            list("Players", "Name", false, "", 2, json!({}))?,
            json!({"type": "ListDatabaseNames", "total": 4, "rows": []})
        );
        assert_eq!(
            names("Players", "Name", true)?,
            json!(["Dan", "Cora", "Ben", "Ada"])
        );
        // A name without a value stands last in both directions.
        assert_eq!(
            names("Players", "Elo", false)?,
            json!(["Cora", "Ben", "Ada", "Dan"])
        );
        assert_eq!(
            names("Players", "Elo", true)?,
            json!(["Ada", "Ben", "Cora", "Dan"])
        );
        assert_eq!(
            names("Players", "Years", true)?,
            json!(["Dan", "Cora", "Ada", "Ben"])
        );
        assert!(
            list("Players", "Name", false, "", 1, json!({"eco_from": "F"})).is_err(),
            "a filter that the window refuses is refused here too"
        );
        Ok(())
    }

    #[test]
    fn a_search_saved_by_an_earlier_version_keeps_its_filters() {
        let earlier = |year, result, extra| {
            let mut query = json!({
                "player": "Ada", "event": null, "year": year, "result": result,
                "sort": "Black", "descending": true, "page": 1
            });
            if let Some(extra) = extra {
                query["extra"] = extra;
            }
            let query: DatabaseGameQuery = serde_json::from_value(query).unwrap();
            let read = json!(query);
            assert_eq!(read["player"], "Ada");
            assert_eq!(read["sort"], "Black");
            assert_eq!(read["descending"], true);
            let extra = &read["extra"];
            json!([
                extra["white"],
                extra["since"],
                extra["until"],
                extra["results"]
            ])
        };
        assert_eq!(earlier(None, None, None), json!(["", null, null, []]));
        assert_eq!(
            earlier(Some("2025"), Some("0-1"), None),
            json!(["", 2025, 2025, ["0-1"]])
        );
        let extra = json!({"white": "Ada", "black": "", "since": 2000, "until": null});
        assert_eq!(
            earlier(None, None, Some(extra.clone())),
            json!(["Ada", 2000, null, []])
        );
        assert_eq!(
            earlier(Some("2025"), None, Some(extra)),
            json!(["Ada", 2025, 2025, []])
        );
    }
}
