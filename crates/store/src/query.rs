use std::cmp::{Ordering, Reverse};
use std::collections::{HashMap, VecDeque};
use std::io;
use std::num::{NonZeroU64, NonZeroUsize};
use std::ops::{Range, RangeInclusive};
use std::str::FromStr;
use std::sync::{Arc, Mutex, PoisonError};

use shakmaty::{Chess, Color, KnownOutcome, Outcome, san::SanPlus};
use zobrist_core::game::{Game, Move};

use crate::codec::{self, Decoder, Location};
use crate::index_file::{self, Card, Games, IndexFile, List};
use crate::shared_games::SharedGames;
use crate::{Database, OpenError, POSITION_STRIDE, PgnGameRow};

const PAGE_SIZE: usize = 100;
const GAME_STRIDE: u64 = 32;

/// The four-digit year of a PGN date, even if its month or day is unknown.
#[must_use]
pub fn pgn_year(date: &str) -> Option<u16> {
    date.split('.')
        .next()
        .filter(|year| year.len() == 4 && year.bytes().all(|digit| digit.is_ascii_digit()))
        .and_then(|year| year.parse().ok())
}

/// The column that orders a game list.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum GameColumn {
    /// The original one-based game number.
    #[default]
    Number,
    /// The White player.
    White,
    /// The Black player.
    Black,
    /// The result marker.
    Result,
    /// The PGN date.
    Date,
    /// The event name.
    Event,
}

impl FromStr for GameColumn {
    type Err = &'static str;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        match value {
            "number" => Ok(Self::Number),
            "white" => Ok(Self::White),
            "black" => Ok(Self::Black),
            "result" => Ok(Self::Result),
            "date" => Ok(Self::Date),
            "event" => Ok(Self::Event),
            _ => Err("expected number, white, black, result, date or event"),
        }
    }
}

/// All supplied filters must match the same game.
#[derive(Debug, Default, Eq, PartialEq)]
pub struct GameQuery {
    /// Case-insensitive substring of either player's name.
    pub player: Option<String>,
    /// Case-insensitive substring of the event.
    pub event: Option<String>,
    /// The exact four-digit year of the PGN date.
    pub year: Option<String>,
    /// The exact result marker.
    pub result: Option<String>,
    /// The column to order matches by.
    pub sort: GameColumn,
    /// Put larger values first. Ties always keep their original order.
    pub descending: bool,
}

impl GameQuery {
    fn keeps_stored_order(&self) -> bool {
        self.sort == GameColumn::Number && !self.descending
    }

    fn compare(&self, left: &PgnGameRow, right: &PgnGameRow) -> Ordering {
        let order = match self.sort {
            GameColumn::Number => left.number.cmp(&right.number),
            GameColumn::White => left.white.cmp(&right.white),
            GameColumn::Black => left.black.cmp(&right.black),
            GameColumn::Result => left.result.cmp(&right.result),
            GameColumn::Date => left.date.cmp(&right.date),
            GameColumn::Event => left.event.cmp(&right.event),
        };
        let order = if self.descending {
            order.reverse()
        } else {
            order
        };
        order.then_with(|| left.number.cmp(&right.number))
    }
}

/// The matches that can still appear on the wanted page.
#[derive(Default)]
struct MatchingRows {
    /// In the stored order the wanted rows so far, otherwise the best so far. Then those up to
    /// the last wanted one come first, and that one is the worst of them.
    rows: Vec<PgnGameRow>,
    sorted: bool,
    total: usize,
}

impl MatchingRows {
    fn add(&mut self, row: &PgnGameRow, query: &GameQuery, wanted: Range<usize>) {
        let rank = self.total;
        self.total += 1;
        if query.keeps_stored_order() {
            if wanted.contains(&rank) {
                self.rows.push(row.clone());
            }
        } else if !self.sorted || query.compare(row, &self.rows[wanted.end - 1]).is_lt() {
            self.rows.push(row.clone());
            self.drop_worst(query, wanted.end);
        }
    }

    /// Adds the matches among later games.
    fn append(&mut self, later: Self, query: &GameQuery, wanted: Range<usize>) {
        if query.keeps_stored_order() {
            let ranks = self.total..;
            let rows = ranks.zip(later.rows);
            self.rows
                .extend(rows.filter_map(|(rank, row)| wanted.contains(&rank).then_some(row)));
        } else {
            self.rows.extend(later.rows);
            self.drop_worst(query, wanted.end);
        }
        self.total += later.total;
    }

    fn drop_worst(&mut self, query: &GameQuery, end: usize) {
        if self.rows.len() / 2 >= end {
            self.rows
                .select_nth_unstable_by(end - 1, |a, b| query.compare(a, b));
            self.rows.truncate(end);
            self.sorted = true;
        }
    }

    fn finish(mut self, query: &GameQuery, wanted: Range<usize>) -> GameList {
        if !query.keeps_stored_order() {
            self.rows.sort_unstable_by(|a, b| query.compare(a, b));
            self.rows.truncate(wanted.end);
            self.rows.drain(..wanted.start.min(self.rows.len()));
        }
        GameList {
            rows: self.rows,
            total: self.total,
        }
    }
}

/// One page of a collection query, or all matches when no page was requested.
#[derive(Debug)]
pub struct GameList {
    /// Rows in the requested order, numbered as in the collection.
    pub rows: Vec<PgnGameRow>,
    /// The number of matches across all pages.
    pub total: usize,
}

/// One continuation of a position, counted once per game.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct DatabaseMove {
    /// Standard algebraic notation, including check and mate.
    pub san: String,
    /// Games that played the move, including unfinished games.
    pub games: usize,
    /// Games won by White.
    pub white_wins: usize,
    /// Games drawn.
    pub draws: usize,
    /// Games won by Black.
    pub black_wins: usize,
}

/// Main-line matches for one position in a collection.
#[derive(Debug)]
pub struct PositionMatches {
    /// All continuations, most played first. Ties are ordered by notation.
    pub moves: Vec<DatabaseMove>,
    /// The requested page of games, optionally limited to a continuation.
    pub games: GameList,
}

/// One continuation across the collections in the comparison.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ComparisonMove {
    /// The move from the requested position.
    pub played: Move,
    /// Standard algebraic notation, including check and mate.
    pub san: String,
    /// One count per source in input order. Absent where the move was never played.
    pub cells: Vec<Option<DatabaseMove>>,
}

/// A matching game and its copies in other collections.
#[derive(Clone, Debug)]
pub struct ComparisonGame {
    /// The header in the first matching collection.
    pub row: PgnGameRow,
    /// Source index and original one-based number for each copy.
    pub origins: Vec<(usize, u64)>,
    /// Main-line moves before the first matching position.
    pub ply: usize,
    /// The next move, or none when this game ends at the match.
    pub san: Option<String>,
}

/// All continuations and a filtered page of games from several collections.
#[derive(Clone, Debug, Default)]
pub struct PositionComparison {
    /// Continuations ordered by combined frequency, then notation.
    pub moves: Vec<ComparisonMove>,
    /// The requested page in source and original game order.
    pub rows: Vec<ComparisonGame>,
    /// Games across all pages after grouping copies.
    pub total: usize,
}

const SAVED_PAGES: usize = 32;
const PAGE_TAG_BYTES: usize = 64 * 1024;

#[derive(Debug, Default)]
pub(super) struct PositionPages(Mutex<VecDeque<Arc<PositionPage>>>);

#[derive(Debug)]
struct PositionPage {
    target: Chess,
    page: NonZeroUsize,
    answer: Mutex<PageAnswer>,
}

#[derive(Debug)]
enum PageAnswer {
    Pending,
    Saved(Arc<PositionComparison>),
    TooLarge,
}

impl PositionPages {
    fn get_or_search(
        &self,
        target: &Chess,
        page: NonZeroUsize,
        search: impl FnOnce() -> Result<PositionComparison, OpenError>,
    ) -> Result<PositionComparison, OpenError> {
        let mut pages = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let entry = if let Some(entry) = pages
            .iter()
            .find(|entry| entry.page == page && entry.target == *target)
        {
            Arc::clone(entry)
        } else {
            // Evict the oldest idle page. Never evict a search while another caller waits for it.
            if pages.len() == SAVED_PAGES {
                let Some(index) = pages.iter().position(|entry| Arc::strong_count(entry) == 1)
                else {
                    drop(pages);
                    return search();
                };
                pages.remove(index);
            }
            let entry = Arc::new(PositionPage {
                target: target.clone(),
                page,
                answer: Mutex::new(PageAnswer::Pending),
            });
            pages.push_back(Arc::clone(&entry));
            entry
        };
        drop(pages);

        let mut answer = entry.answer.lock().unwrap_or_else(PoisonError::into_inner);
        match &*answer {
            PageAnswer::Saved(result) => {
                let result = Arc::clone(result);
                drop(answer);
                Ok((*result).clone())
            }
            PageAnswer::TooLarge => {
                drop(answer);
                search()
            }
            PageAnswer::Pending => {
                let result = search()?;
                // Only PGN tags can grow without a chess rule or the page size bounding them.
                let bytes: usize = result
                    .rows
                    .iter()
                    .map(|game| {
                        let row = &game.row;
                        row.white.len()
                            + row.black.len()
                            + row.date.len()
                            + row.event.len()
                            + row.result.len()
                            + row.eco.as_ref().map_or(0, String::len)
                            + row.white_elo.as_ref().map_or(0, String::len)
                            + row.black_elo.as_ref().map_or(0, String::len)
                    })
                    .sum();
                *answer = if bytes <= PAGE_TAG_BYTES {
                    PageAnswer::Saved(Arc::new(result.clone()))
                } else {
                    PageAnswer::TooLarge
                };
                Ok(result)
            }
        }
    }
}

impl ComparisonMove {
    fn count(&mut self, source: usize, result: Outcome) {
        let row = self.cells[source].get_or_insert_with(|| DatabaseMove {
            san: self.san.clone(),
            ..DatabaseMove::default()
        });
        row.games += 1;
        match result {
            Outcome::Known(KnownOutcome::Decisive {
                winner: Color::White,
            }) => row.white_wins += 1,
            Outcome::Known(KnownOutcome::Decisive {
                winner: Color::Black,
            }) => row.black_wins += 1,
            Outcome::Known(KnownOutcome::Draw) => row.draws += 1,
            Outcome::Unknown => {}
        }
    }

    /// Adds the counts of the same move in other games of these sources.
    fn add(&mut self, other: Self) {
        for (cell, more) in self.cells.iter_mut().zip(other.cells) {
            let (Some(row), Some(more)) = (&mut *cell, &more) else {
                *cell = cell.take().or(more);
                continue;
            };
            row.games += more.games;
            row.white_wins += more.white_wins;
            row.draws += more.draws;
            row.black_wins += more.black_wins;
        }
    }

    fn order(&self) -> (Reverse<usize>, &str) {
        (
            Reverse(self.cells.iter().flatten().map(|cell| cell.games).sum()),
            &self.san,
        )
    }
}

/// What a single collection is asked for.
#[derive(Clone, Copy)]
struct Request<'a> {
    target: &'a Chess,
    san: Option<&'a str>,
    years: Option<&'a RangeInclusive<u16>>,
    /// The rank of the first game to show.
    offset: usize,
    /// The numbers of games in ascending order that another collection shows. They count for
    /// the moves but have no rank here.
    hidden: &'a [u64],
}

impl Request<'_> {
    /// Whether a game with the position has a rank.
    fn ranks(&self, number: u64, next: Option<&str>) -> bool {
        (self.san.is_none() || self.san == next) && self.hidden.binary_search(&number).is_err()
    }
}

impl Database {
    /// Searches each main line up to the first occurrence of the position, ignoring clocks.
    /// A final position matches only when no continuation is selected. Pages start at one
    /// and contain at most 100 games in their original order.
    pub fn search_position(
        &mut self,
        target: &Chess,
        san: Option<&str>,
        page: NonZeroUsize,
    ) -> Result<PositionMatches, OpenError> {
        let comparison =
            Self::compare_position(std::slice::from_ref(self), target, None, san, page)?;
        Ok(PositionMatches {
            moves: comparison
                .moves
                .into_iter()
                .flat_map(|row| row.cells)
                .flatten()
                .collect(),
            games: GameList {
                rows: comparison.rows.into_iter().map(|game| game.row).collect(),
                total: comparison.total,
            },
        })
    }

    /// Compares the first main-line occurrence in each game, ignoring the position's clocks.
    /// The zero-based source and SAN filters restrict only the page, never the counts.
    /// Copies with named players, matching roster tags, result, start and complete main line
    /// are paired in file order across sources. Repeats within one source remain separate.
    /// The selected source, if any, comes first in each row. Pages of 100 start at one.
    pub fn compare_position(
        sources: &[Self],
        target: &Chess,
        source: Option<usize>,
        san: Option<&str>,
        page: NonZeroUsize,
    ) -> Result<PositionComparison, OpenError> {
        let search = || Self::compare_position_filtered(sources, target, source, san, page, None);
        if let [database] = sources
            && source.is_none()
            && san.is_none()
        {
            database
                .indexes
                .position_pages
                .get_or_search(target, page, search)
        } else {
            search()
        }
    }

    /// Like [`Self::compare_position`], restricting both counts and games to the selected
    /// years. Unknown years match only when no date restriction is in effect.
    pub fn compare_position_filtered(
        sources: &[Self],
        target: &Chess,
        source: Option<usize>,
        san: Option<&str>,
        page: NonZeroUsize,
        years: Option<&RangeInclusive<u16>>,
    ) -> Result<PositionComparison, OpenError> {
        Self::compare_position_by_source(sources, target, source, san, page, |_| years)
    }

    /// Like [`Self::compare_position_filtered`], choosing a range for each zero-based
    /// source index. Only eligible copies contribute to a matching game's origins.
    pub fn compare_position_by_source<'a>(
        sources: &[Self],
        target: &Chess,
        source: Option<usize>,
        san: Option<&str>,
        page: NonZeroUsize,
        years: impl Fn(usize) -> Option<&'a RangeInclusive<u16>>,
    ) -> Result<PositionComparison, OpenError> {
        if source.is_some_and(|index| index >= sources.len()) {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "Unknown collection").into());
        }
        let years: Vec<_> = (0..sources.len()).map(years).collect();
        let offset = (page.get() - 1).saturating_mul(PAGE_SIZE);
        let mut found = match sources {
            [] => PositionComparison::default(),
            [database] => database.compare_alone(Request {
                target,
                san,
                years: years[0],
                offset,
                hidden: &[],
            })?,
            _ => Self::compare_together(sources, target, source, san, offset, &years)?,
        };
        found
            .moves
            .sort_unstable_by(|a, b| a.order().cmp(&b.order()));
        Ok(found)
    }

    /// Joins the answers of several collections. Of the copies of a game only the first is
    /// counted and shown.
    fn compare_together(
        sources: &[Self],
        target: &Chess,
        source: Option<usize>,
        san: Option<&str>,
        offset: usize,
        years: &[Option<&RangeInclusive<u16>>],
    ) -> Result<PositionComparison, OpenError> {
        let shared = SharedGames::of(sources)?;
        let shared = shared.with_position(sources, target, san)?;
        // The copies of each game in each collection where its year counts.
        let shared: Vec<Vec<_>> = shared
            .into_iter()
            .map(|copies| {
                let copies = copies.chunk_by(|a, b| a.source == b.source);
                copies
                    .filter(|copies| copies[0].in_years(years[copies[0].source]))
                    .collect()
            })
            .collect();
        let mut hidden = vec![Vec::new(); sources.len()];
        if source.is_none() {
            for copies in &shared {
                // A collection can hold a game more than once. Its second copy matches only
                // the second copy in another collection.
                let mut shown = 0;
                for copies in copies {
                    let repeated = copies.iter().take(shown);
                    hidden[copies[0].source].extend(repeated.map(|game| game.number));
                    shown = shown.max(copies.len());
                }
            }
        }

        let mut moves: HashMap<_, ComparisonMove> = HashMap::new();
        let mut rows: Vec<ComparisonGame> = Vec::new();
        let mut on_page = HashMap::new();
        let mut total = 0;
        for (index, database) in sources.iter().enumerate() {
            hidden[index].sort_unstable();
            let include = source.is_none_or(|selected| selected == index);
            let shows = include && rows.len() < PAGE_SIZE;
            let found = database.compare_alone(Request {
                target,
                san,
                years: years[index],
                offset: if shows {
                    offset.saturating_sub(total)
                } else {
                    usize::MAX
                },
                hidden: &hidden[index],
            })?;
            for mut found in found.moves {
                let joined = moves.entry(found.played).or_insert_with(|| ComparisonMove {
                    played: found.played,
                    san: found.san,
                    cells: vec![None; sources.len()],
                });
                joined.cells[index] = found.cells[0].take();
            }
            if include {
                total += found.total;
                let free = PAGE_SIZE - rows.len();
                for mut game in found.rows.into_iter().take(free) {
                    game.origins = vec![(index, game.row.number)];
                    on_page.insert((index, game.row.number), rows.len());
                    rows.push(game);
                }
            }
        }
        for copies in &shared {
            for shown in copies {
                for (place, game) in shown.iter().enumerate() {
                    let Some(&row) = on_page.get(&(game.source, game.number)) else {
                        continue;
                    };
                    let others = copies
                        .iter()
                        .filter(|copies| copies[0].source != game.source)
                        .filter_map(|copies| copies.get(place));
                    rows[row]
                        .origins
                        .extend(others.map(|copy| (copy.source, copy.number)));
                }
            }
        }
        Ok(PositionComparison {
            moves: moves.into_values().collect(),
            rows,
            total,
        })
    }

    fn compare_alone(&self, request: Request<'_>) -> Result<PositionComparison, OpenError> {
        let Request { target, offset, .. } = request;
        let (first, found) = self.compare_indexed(request).unwrap_or_default();
        let every_game = request.san.is_none() && request.hidden.is_empty();
        if first == 0
            && every_game
            && request.years.is_none()
            && let Some(summary) = self.openings()?.and_then(|book| book.get(target))
        {
            return self.opening_page(summary, target, offset);
        }
        let PositionComparison {
            moves,
            mut rows,
            mut total,
        } = found;
        let mut moves: HashMap<_, _> = moves.into_iter().map(|row| (row.played, row)).collect();
        // If every match has a rank, only the tags of the page are read.
        let tag_rows = every_game.then(|| {
            offset.saturating_sub(total)..offset.saturating_add(PAGE_SIZE).saturating_sub(total)
        });
        self.visit_positions(
            target,
            first,
            tag_rows.as_ref(),
            request.years,
            |number, record, found| {
                let next = found
                    .next
                    .map(|played| count_move(&mut moves, played, target, record.result));
                if !request.ranks(number, next) {
                    return;
                }
                if total >= offset && rows.len() < PAGE_SIZE {
                    rows.push(ComparisonGame {
                        row: PgnGameRow::from_tags(number, &record.tags, record.result),
                        origins: vec![(0, number)],
                        ply: found.ply,
                        san: next.map(str::to_owned),
                    });
                }
                total += 1;
            },
        )?;
        Ok(PositionComparison {
            moves: moves.into_values().collect(),
            rows,
            total,
        })
    }

    /// The answer for the first games and their number, if there is an index without damage.
    fn compare_indexed(&self, request: Request<'_>) -> Option<(u64, PositionComparison)> {
        let index = self.index.as_ref()?;
        let found = match index.find(request.target).ok()? {
            Games::Common(list) => self.compare_listed(index, &list, request),
            Games::Candidates(games) => self.compare_candidates(index, &games, request),
        };
        Some((index.games, found.ok()?))
    }

    /// Replays the few games that the index names for a position.
    fn compare_candidates(
        &self,
        index: &IndexFile,
        games: &[u64],
        request: Request<'_>,
    ) -> io::Result<PositionComparison> {
        let target = request.target;
        let cards = index.cards(games)?;
        let found = index_file::read_together(&cards, |card| self.replay_card(card, target))?;
        let mut moves = HashMap::new();
        let mut rows = Vec::new();
        let mut total = 0;
        for (card, found) in cards.into_iter().zip(found) {
            let Some(found) = found else {
                continue;
            };
            if request.years.is_some_and(|years| {
                pgn_year(&card.row.date).is_none_or(|year| !years.contains(&year))
            }) {
                continue;
            }
            let next = found
                .next
                .map(|played| count_move(&mut moves, played, target, card.result));
            if !request.ranks(card.row.number, next) {
                continue;
            }
            if total >= request.offset && rows.len() < PAGE_SIZE {
                rows.push(ComparisonGame {
                    origins: vec![(0, card.row.number)],
                    row: card.row,
                    ply: found.ply,
                    san: next.map(str::to_owned),
                });
            }
            total += 1;
        }
        Ok(PositionComparison {
            moves: moves.into_values().collect(),
            rows,
            total,
        })
    }

    /// Reads the counts of a common position and one page of its games.
    fn compare_listed(
        &self,
        index: &IndexFile,
        list: &List,
        request: Request<'_>,
    ) -> io::Result<PositionComparison> {
        let Request { target, years, .. } = request;
        let moves = list.played(target)?;
        let name = |next: usize| moves[next].as_ref().map(|(_, san)| san.as_str());
        let selected = list.selected(target, request.san)?;
        let selected = selected.as_deref();
        let runs = index.runs(list, years)?;
        let listed = |number: &u64| *number <= index.games;
        let hidden = &request.hidden[..request.hidden.partition_point(listed)];
        let total: usize = runs.iter().map(|run| run.matching(selected)).sum();
        let total = total.checked_sub(hidden.len()).ok_or_else(codec::damaged)?;
        let wanted = request.offset..request.offset.saturating_add(PAGE_SIZE);
        let page = index.page(list, &runs, selected, years, hidden, wanted)?;
        let numbers: Vec<_> = page.iter().map(|game| game.number).collect();
        let mut rows = Vec::with_capacity(page.len());
        for (card, game) in index.cards(&numbers)?.into_iter().zip(page) {
            let ply = match game.ply {
                Some(ply) => ply,
                None => {
                    self.replay_card(&card, target)?
                        .ok_or_else(codec::damaged)?
                        .ply
                }
            };
            rows.push(ComparisonGame {
                origins: vec![(0, card.row.number)],
                row: card.row,
                ply,
                san: name(game.next).map(str::to_owned),
            });
        }
        let moves = moves
            .into_iter()
            .enumerate()
            .filter_map(|(next, played)| {
                let (played, san) = played?;
                let count = |kind: usize| runs.iter().map(|run| run.counts[next][kind]).sum();
                let [games, white_wins, black_wins, draws] = std::array::from_fn(count);
                (games > 0).then(|| ComparisonMove {
                    played,
                    cells: vec![Some(DatabaseMove {
                        san: san.clone(),
                        games,
                        white_wins,
                        draws,
                        black_wins,
                    })],
                    san,
                })
            })
            .collect();
        Ok(PositionComparison { moves, rows, total })
    }

    fn replay_card(&self, card: &Card, target: &Chess) -> io::Result<Option<codec::Occurrence>> {
        codec::find_position(self, card.location, card.moves, card.set_up, target)
    }

    /// Searches headers across the collection. Pages contain up to 100 matches and count from 1.
    pub fn query(
        &mut self,
        query: &GameQuery,
        page: Option<NonZeroUsize>,
    ) -> Result<GameList, OpenError> {
        if let Some(page) = page
            && query.sort == GameColumn::Number
            && query.player.is_none()
            && query.event.is_none()
            && query.year.is_none()
            && query.result.is_none()
        {
            return self.numbered_page(page, query.descending);
        }
        self.query_filtered(query, page, |_| true)
    }

    fn numbered_page(&self, page: NonZeroUsize, descending: bool) -> Result<GameList, OpenError> {
        let total = usize::try_from(self.game_count()).map_err(|_| OpenError::Damaged)?;
        let offset = (page.get() - 1).saturating_mul(PAGE_SIZE).min(total);
        let end = offset.saturating_add(PAGE_SIZE).min(total);
        let (start, stop) = if descending {
            (total - end, total - offset)
        } else {
            (offset, end)
        };
        if let Some(index) = &self.index
            && let Ok(mut rows) = self.indexed_rows(index, start as u64..stop as u64)
        {
            if descending {
                rows.reverse();
            }
            return Ok(GameList { rows, total });
        }
        let pages = &self.indexes.pages;
        let pages = if let Some(pages) = pages.get() {
            pages
        } else {
            // Validate every tag reference, including those outside the requested page.
            let mut decoder = self.decoder()?;
            let mut locations = Vec::new();
            for index in 0..total {
                if index.is_multiple_of(PAGE_SIZE) {
                    locations.push(decoder.location());
                }
                decoder.skip_row()?;
            }
            decoder.check_row_end()?;
            pages.get_or_init(|| locations)
        };
        let mut rows = Vec::with_capacity(stop - start);
        if start < stop {
            let block = start / PAGE_SIZE;
            let first = block * PAGE_SIZE;
            let mut decoder = Decoder::new(self, first as u64, pages[block])?;
            for _ in first..start {
                decoder.skip_row()?;
            }
            for index in start..stop {
                rows.push(
                    decoder
                        .next_row(index as u64 + 1)?
                        .ok_or(OpenError::Damaged)?,
                );
            }
            if descending {
                rows.reverse();
            }
        }
        Ok(GameList { rows, total })
    }

    /// Reads adjacent rows from the index and those of games that it lacks from the collection.
    fn indexed_rows(&self, index: &IndexFile, games: Range<u64>) -> io::Result<Vec<PgnGameRow>> {
        let numbers: Vec<_> = (games.start..games.end.min(index.games)).collect();
        let cards = index.cards(&numbers)?;
        let mut rows: Vec<_> = cards.into_iter().map(|card| card.row).collect();
        if games.end > index.games {
            let mut decoder = Decoder::for_few_games(self, index.games, index.end)?;
            for number in index.games..games.end {
                if number < games.start {
                    decoder.skip_row()?;
                } else {
                    rows.push(decoder.next_row(number + 1)?.ok_or_else(codec::damaged)?);
                }
            }
        }
        Ok(rows)
    }

    /// Applies an additional header filter before sorting, counting and paging matches.
    pub fn query_filtered(
        &mut self,
        query: &GameQuery,
        page: Option<NonZeroUsize>,
        predicate: impl Fn(&PgnGameRow) -> bool + Sync,
    ) -> Result<GameList, OpenError> {
        let offset = page.map_or(0, |page| (page.get() - 1).saturating_mul(PAGE_SIZE));
        let end = page.map_or(usize::MAX, |_| offset.saturating_add(PAGE_SIZE));
        let player = query.player.as_deref().map(str::to_lowercase);
        let event = query.event.as_deref().map(str::to_lowercase);
        let matches = |row: &PgnGameRow| {
            player.as_ref().is_none_or(|name| {
                row.white.to_lowercase().contains(name) || row.black.to_lowercase().contains(name)
            }) && event
                .as_ref()
                .is_none_or(|text| row.event.to_lowercase().contains(text))
                && query.year.as_deref().is_none_or(|year| {
                    year.len() == 4
                        && year.bytes().all(|digit| digit.is_ascii_digit())
                        && row.date.split('.').next() == Some(year)
                })
                && query
                    .result
                    .as_ref()
                    .is_none_or(|result| row.result == *result)
        };
        let mut found = MatchingRows::default();
        let mut listed = 0;
        let mut start = Location::default();
        if let Some(index) = &self.index {
            let select = |rows: &mut MatchingRows, row: &PgnGameRow| {
                if matches(row) && predicate(row) {
                    rows.add(row, query, 0..end);
                }
            };
            let mut indexed = MatchingRows::default();
            let take = |rows| indexed.append(rows, query, offset..end);
            if index.select_rows(select, take).is_ok() {
                found = indexed;
                listed = index.games;
                start = index.end;
            }
        }
        if listed == 0 || listed < self.game_count() {
            let mut decoder = if listed == 0 {
                self.decoder()?
            } else {
                Decoder::for_few_games(self, listed, start)?
            };
            for number in listed + 1.. {
                let Some(row) = decoder.next_row(number)? else {
                    break;
                };
                if matches(&row) && predicate(&row) {
                    found.add(&row, query, offset..end);
                }
            }
        }
        Ok(found.finish(query, offset..end))
    }

    /// Reads the complete game with this original number, or `None` past the last game.
    /// The first lookup verifies preceding games. Later lookups reuse their checkpoints.
    pub fn game(&mut self, number: NonZeroU64) -> Result<Option<Game>, OpenError> {
        let target = number.get() - 1;
        if target >= self.game_count() {
            return Ok(None);
        }
        if let Some((start, mut decoder)) = self.decoder_before(target)? {
            for _ in start..target {
                decoder.skip_stored_game()?;
            }
            return Ok(decoder.next_game()?);
        }
        let mut checkpoints = self
            .indexes
            .games
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        // Checkpoint zero is implicit. Record a new one only after verifying its prefix.
        let verified = checkpoints.len() as u64 * GAME_STRIDE;
        let block =
            usize::try_from(target.min(verified) / GAME_STRIDE).map_err(|_| OpenError::Damaged)?;
        let start = block as u64 * GAME_STRIDE;
        let location = block
            .checked_sub(1)
            .map_or(Location::default(), |previous| checkpoints[previous]);
        let mut decoder = Decoder::new(self, start, location)?;
        for index in start..target {
            decoder.skip_game(index < verified)?;
            if (index + 1).is_multiple_of(GAME_STRIDE) && index >= verified {
                checkpoints.push(decoder.location());
            }
        }
        drop(checkpoints);
        Ok(decoder.next_game()?)
    }
}

fn count_move<'a>(
    moves: &'a mut HashMap<Move, ComparisonMove>,
    played: Move,
    target: &Chess,
    result: Outcome,
) -> &'a str {
    let row = moves.entry(played).or_insert_with(|| ComparisonMove {
        played,
        san: notation(played, target),
        cells: vec![None],
    });
    row.count(0, result);
    row.san.as_str()
}

impl List {
    /// The next moves and their notation, or none where games end.
    pub(super) fn played(&self, target: &Chess) -> io::Result<Vec<Option<(Move, String)>>> {
        let played = |code: u16| {
            let played = codec::legal_move(code, target)?.map_or(Move::Null, Move::Legal);
            Ok((played, notation(played, target)))
        };
        self.moves
            .iter()
            .map(|code| code.map(played).transpose())
            .collect()
    }

    /// Which of the next moves are this one, if only one move counts.
    pub(super) fn selected(
        &self,
        target: &Chess,
        san: Option<&str>,
    ) -> io::Result<Option<Vec<bool>>> {
        let Some(san) = san else {
            return Ok(None);
        };
        let moves = self.played(target)?;
        let selects =
            |next: &Option<(Move, String)>| next.as_ref().is_some_and(|(_, name)| name == san);
        Ok(Some(moves.iter().map(selects).collect()))
    }
}

pub(super) fn notation(played: Move, target: &Chess) -> String {
    match played {
        Move::Legal(legal) => SanPlus::from_move(target.clone(), legal).to_string(),
        Move::Null => "--".to_owned(),
    }
}

/// Complete counts for positions that a sample of the games suggests are common.
#[derive(Default, Debug)]
pub(super) struct Book {
    entries: HashMap<Chess, usize>,
    // Absent where the collection exceeds a limit. A partial summary would silently undercount.
    summaries: Vec<Option<Summary>>,
    retained: usize,
}
#[derive(Clone, Default, Debug)]
pub(super) struct Summary {
    // (zero-based match rank, zero-based game number), both in file order.
    checkpoints: Vec<(usize, u64)>,
    last: Option<u64>,
    total: usize,
    moves: HashMap<Move, ComparisonMove>,
}
impl Book {
    pub(super) fn sample(database: &Database) -> Result<Self, OpenError> {
        let mut book = Self::default();
        let count = database.game_count();
        let mut selected = std::collections::HashSet::new();
        // Sampling chooses which positions to accelerate. The full pass counts
        // every occurrence, even transpositions and games with a custom start.
        let n = count.min(1024);
        for bucket in 0..n {
            let from = bucket * count / n;
            let to = (bucket + 1) * count / n;
            // Vary the sample offset so periodic game order cannot lock onto a single line.
            let number =
                from + ((bucket + 17).wrapping_mul(11_400_714_819_323_198_485) >> 32) % (to - from);
            crate::codec::sample_opening(database, number, |board| {
                let next = book.entries.len();
                if next < 1024 && !selected.insert(board.clone()) {
                    book.entries.entry(board.clone()).or_insert(next);
                }
            })?;
        }
        book.summaries = book.summaries().into_iter().map(Some).collect();
        Ok(book)
    }

    fn get(&self, position: &Chess) -> Option<&Summary> {
        self.summaries[*self.entries.get(position)?].as_ref()
    }

    /// Empty counts for a run of games. Pass them to [`Self::append`] in file order.
    pub(super) fn summaries(&self) -> Vec<Summary> {
        vec![Summary::default(); self.entries.len()]
    }

    pub(super) fn record(
        &self,
        summaries: &mut [Summary],
        number: u64,
        position: &Chess,
        next: Option<Move>,
        result: Outcome,
    ) {
        if crate::positions::home_pawns(position).count_ones() < 12 {
            return;
        }
        let Some(&entry) = self.entries.get(position) else {
            return;
        };
        let summary = &mut summaries[entry];
        if summary.last == Some(number) {
            return;
        }
        if summary.total.is_multiple_of(PAGE_SIZE)
            || summary.last.is_none_or(|last| number - last >= 2048)
        {
            summary.checkpoints.push((summary.total, number));
        }
        summary.last = Some(number);
        summary.total += 1;
        if let Some(played) = next {
            count_move(&mut summary.moves, played, position, result);
        }
    }

    /// Adds the counts of the games that follow those already in the book.
    pub(super) fn append(&mut self, summaries: Vec<Summary>) {
        for (entry, more) in self.summaries.iter_mut().zip(summaries) {
            let Some(summary) = entry else {
                continue;
            };
            let marks = &mut summary.checkpoints;
            if marks.capacity() - marks.len() < more.checkpoints.len() {
                let room = more
                    .checkpoints
                    .len()
                    .max(marks.capacity().clamp(16, 16384));
                let limit = 64 * 1024 * 1024 / size_of::<(usize, u64)>();
                let before = marks.capacity();
                if self.retained + room > limit || marks.try_reserve_exact(room).is_err() {
                    self.retained -= before;
                    *entry = None;
                    continue;
                }
                self.retained += marks.capacity() - before;
            }
            marks.extend(
                more.checkpoints
                    .into_iter()
                    .map(|(rank, number)| (summary.total + rank, number)),
            );
            summary.last = more.last.or(summary.last);
            summary.total += more.total;
            for (played, row) in more.moves {
                if let Some(known) = summary.moves.get_mut(&played) {
                    known.add(row);
                } else {
                    summary.moves.insert(played, row);
                }
            }
            if summary.moves.len() > 128 {
                self.retained -= summary.checkpoints.capacity();
                *entry = None;
            }
        }
    }
}

impl Database {
    fn opening_page(
        &self,
        summary: &Summary,
        target: &Chess,
        offset: usize,
    ) -> Result<PositionComparison, OpenError> {
        let total = summary.total;
        let mut moves = summary.moves.values().cloned().collect::<Vec<_>>();
        moves.sort_unstable_by(|a, b| a.order().cmp(&b.order()));
        let mut rows = Vec::new();
        let mut line = Vec::new();

        if offset < total {
            // The last checkpoint at or before the page. The matches up to the page are skipped.
            let nearest = summary
                .checkpoints
                .partition_point(|(rank, _)| *rank <= offset)
                .checked_sub(1)
                .ok_or(OpenError::Damaged)?;
            let mut marks = summary.checkpoints[nearest..].iter().peekable();
            let (mut rank, start) = summary.checkpoints[nearest];
            let (mut next, mut decoder) = self.decoder_before(start)?.ok_or(OpenError::Damaged)?;
            let mut number = start;

            while number < self.game_count() {
                if let Some((_, marked)) = marks.next_if(|(marked, _)| *marked == rank) {
                    number = *marked;
                }
                if number - next >= POSITION_STRIDE {
                    (next, decoder) = self.decoder_before(number)?.ok_or(OpenError::Damaged)?;
                }
                for _ in next..number {
                    decoder.skip_position()?;
                }

                let record = decoder
                    .next_position(target, &mut line, rank >= offset, None)?
                    .ok_or(OpenError::Damaged)?;
                next = number + 1;
                rank += usize::from(record.found.is_some());
                if let Some(found) = record.found
                    && rank > offset
                {
                    let san = found
                        .next
                        .map(|played| {
                            summary
                                .moves
                                .get(&played)
                                .map(|row| row.san.clone())
                                .ok_or(OpenError::Damaged)
                        })
                        .transpose()?;
                    rows.push(ComparisonGame {
                        row: PgnGameRow::from_tags(number + 1, &record.tags, record.result),
                        origins: vec![(0, number + 1)],
                        ply: found.ply,
                        san,
                    });
                    if rows.len() == PAGE_SIZE.min(total - offset) {
                        break;
                    }
                }
                number += 1;
            }
        }

        if rows.len() != total.saturating_sub(offset).min(PAGE_SIZE) {
            return Err(OpenError::Damaged);
        }
        Ok(PositionComparison { moves, rows, total })
    }
}

#[cfg(test)]
mod tests {
    use std::num::{NonZeroU64, NonZeroUsize};
    use std::path::Path;
    use std::sync::Barrier;
    use std::sync::atomic::Ordering;
    use std::thread;

    use shakmaty::{Chess, Position};

    use super::{Database, PositionComparison};

    fn fixture() -> Database {
        Database::open(Path::new("tests/fixtures/clean.zobrist")).unwrap()
    }

    fn first_page(database: &Database) -> PositionComparison {
        Database::compare_position(
            std::slice::from_ref(database),
            &Chess::default(),
            None,
            None,
            NonZeroUsize::MIN,
        )
        .unwrap()
    }

    #[test]
    fn concurrent_position_requests_read_at_most_one_page_search() {
        let control = fixture();
        let expected = first_page(&control);
        let budget = control.indexes.bytes_read.load(Ordering::Relaxed);
        assert!(budget > 0);
        let database = fixture();
        let start = Barrier::new(8);
        thread::scope(|scope| {
            for _ in 0..8 {
                scope.spawn(|| {
                    let handle = database.clone();
                    start.wait();
                    let page = first_page(&handle);
                    assert_eq!(page.total, 2);
                    assert_eq!(page.moves, expected.moves);
                    assert_eq!(
                        page.rows
                            .iter()
                            .map(|game| (game.row.number, game.ply, game.san.as_deref()))
                            .collect::<Vec<_>>(),
                        [(1, 0, Some("e4")), (2, 0, Some("f3"))]
                    );
                });
            }
        });
        let bytes = database.indexes.bytes_read.load(Ordering::Relaxed);
        assert!(
            bytes <= budget,
            "read {bytes} bytes for a single-search budget of {budget}"
        );
        assert_eq!(first_page(&database).total, 2);
        assert_eq!(database.indexes.bytes_read.load(Ordering::Relaxed), bytes);
    }

    #[test]
    fn saved_pages_respect_the_position_page_filters_and_open_file() {
        let database = fixture();
        let sources = std::slice::from_ref(&database);
        let start = Chess::default();
        let first = NonZeroUsize::MIN;
        let mut answer = first_page(&database);
        answer.rows.clear();
        let after = start
            .clone()
            .play(
                "e2e4"
                    .parse::<shakmaty::uci::UciMove>()
                    .unwrap()
                    .to_move(&start)
                    .unwrap(),
            )
            .unwrap();
        let reply = Database::compare_position(sources, &after, None, None, first).unwrap();
        assert_eq!(reply.total, 1);
        assert_eq!(reply.rows[0].ply, 1);
        assert_eq!(reply.rows[0].san.as_deref(), Some("e5"));
        let second =
            Database::compare_position(sources, &start, None, None, NonZeroUsize::new(2).unwrap())
                .unwrap();
        assert_eq!(second.total, 2);
        assert!(second.rows.is_empty());
        let selected =
            Database::compare_position(sources, &start, None, Some("f3"), first).unwrap();
        assert_eq!(selected.total, 1);
        assert_eq!(selected.rows[0].row.number, 2);
        assert!(Database::compare_position(sources, &start, Some(1), None, first).is_err());
        let filtered = Database::compare_position_filtered(
            sources,
            &start,
            None,
            None,
            first,
            Some(&(2025..=2026)),
        )
        .unwrap();
        assert_eq!(filtered.total, 0);
        let grouped =
            Database::compare_position(&[database.clone(), fixture()], &start, None, None, first)
                .unwrap();
        assert_eq!(grouped.rows[0].origins, [(0, 1), (1, 1)]);
        assert_eq!(first_page(&database).rows.len(), 2);
        let reopened = fixture();
        let before = reopened.indexes.bytes_read.load(Ordering::Relaxed);
        assert_eq!(first_page(&reopened).rows.len(), 2);
        assert!(reopened.indexes.bytes_read.load(Ordering::Relaxed) > before);
    }

    #[test]
    fn failed_and_oversized_searches_do_not_supply_later_answers() {
        let pages = super::PositionPages::default();
        let target = Chess::default();
        let page = NonZeroUsize::MIN;
        let fail = || Err(super::OpenError::Read(std::io::Error::other("read failed")));
        assert!(pages.get_or_search(&target, page, fail).is_err());
        let mut large = first_page(&fixture());
        large.rows[0].row.black_elo = Some("1".repeat(64 * 1024));
        let result = pages.get_or_search(&target, page, || Ok(large)).unwrap();
        assert_eq!(result.total, 2);
        assert!(pages.get_or_search(&target, page, fail).is_err());
    }

    #[test]
    fn older_pages_can_be_read_again_after_eviction() {
        let database = fixture();
        assert_eq!(first_page(&database).total, 2);
        for page in 2..=33 {
            let result = Database::compare_position(
                std::slice::from_ref(&database),
                &Chess::default(),
                None,
                None,
                NonZeroUsize::new(page).unwrap(),
            )
            .unwrap();
            assert!(result.rows.is_empty());
        }
        let before = database.indexes.bytes_read.load(Ordering::Relaxed);
        assert_eq!(first_page(&database).total, 2);
        assert!(database.indexes.bytes_read.load(Ordering::Relaxed) > before);
    }

    #[test]
    fn a_number_after_the_last_game_is_answered_without_reading_the_others() {
        let mut database = fixture();
        let before = database.indexes.bytes_read.load(Ordering::Relaxed);
        for number in [3, u64::MAX] {
            let number = NonZeroU64::new(number).unwrap();
            assert!(database.game(number).unwrap().is_none());
        }
        assert_eq!(database.indexes.bytes_read.load(Ordering::Relaxed), before);
    }
}
