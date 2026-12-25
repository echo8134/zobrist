//! Finds positions by replaying games. Only equality of positions can produce a match.

use std::collections::{HashMap, HashSet};
use std::io;
use std::ops::{Range, RangeInclusive};
use std::sync::PoisonError;

use zobrist_core::game::Move;
use zobrist_core::rules::{ChessMove, ChessPosition, Color, Piece};

use crate::codec::{Decoder, Location, Occurrence, PositionRecord, damaged};
use crate::index_file::{BLOCK_GAMES, Covered, READERS, read_together};
use crate::{Database, OpenError};

const MAX_REPERTOIRE_POSITIONS: usize = 100_000;

#[derive(Debug, Default)]
pub(super) enum Repertoire {
    #[default]
    Unread,
    Indexed(HashMap<ChessPosition, Vec<ChessMove>>),
    Scan,
}

pub(super) fn home_pawns(position: &ChessPosition) -> u16 {
    let board = position.board();
    let white = board.pieces(Color::White, Piece::Pawn).bits().to_le_bytes()[1];
    let black = board.pieces(Color::Black, Piece::Pawn).bits().to_le_bytes()[6];
    u16::from_le_bytes([white, black])
}

impl Database {
    /// All continuations in the game trees, including variations and repeated positions.
    pub fn repertoire_moves(&self, target: &ChessPosition) -> Result<Vec<ChessMove>, OpenError> {
        Ok(self
            .repertoire_lines([target])?
            .remove(target)
            .unwrap_or_default())
    }

    /// Continuations for the matching positions, scanning a large collection only once.
    pub fn repertoire_lines<'a>(
        &self,
        targets: impl IntoIterator<Item = &'a ChessPosition>,
    ) -> Result<HashMap<&'a ChessPosition, Vec<ChessMove>>, OpenError> {
        let mut lines = self.repertoire_entries(targets)?;
        lines.retain(|_, moves| !moves.is_empty());
        Ok(lines)
    }

    /// Positions present in any repertoire line, including its final position.
    pub fn repertoire_positions<'a>(
        &self,
        targets: impl IntoIterator<Item = &'a ChessPosition>,
    ) -> Result<impl Iterator<Item = &'a ChessPosition>, OpenError> {
        Ok(self.repertoire_entries(targets)?.into_keys())
    }

    fn repertoire_entries<'a>(
        &self,
        targets: impl IntoIterator<Item = &'a ChessPosition>,
    ) -> Result<HashMap<&'a ChessPosition, Vec<ChessMove>>, OpenError> {
        let mut index = self
            .indexes
            .repertoire
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        let mut lines = match &*index {
            Repertoire::Indexed(table) => {
                return Ok(targets
                    .into_iter()
                    .filter_map(|target| table.get(target).map(|moves| (target, moves.clone())))
                    .collect());
            }
            Repertoire::Unread => Some(HashMap::new()),
            Repertoire::Scan => None,
        };
        let targets: HashSet<_> = targets.into_iter().collect();
        let mut matches = HashMap::new();
        let mut record = |position: &ChessPosition, next: Option<ChessMove>| {
            let add = |moves: &mut Vec<_>| {
                if let Some(played) = next
                    && !moves.contains(&played)
                {
                    moves.push(played);
                }
            };
            if let Some(&target) = targets.get(position) {
                add(matches.entry(target).or_default());
            }
            if let Some(table) = &mut lines {
                add(table.entry(position.clone()).or_default());
                if table.len() > MAX_REPERTOIRE_POSITIONS {
                    lines = None;
                }
            }
        };
        let mut decoder = Decoder::new(self, 0, Location::default())?;
        while let Some(game) = decoder.next_game()? {
            let mut pending = vec![game.steps()];
            while let Some(line) = pending.pop() {
                let mut line = line.peekable();
                while let Some(step) = line.next() {
                    pending.extend(step.variations());
                    let Move::Legal(played) = step.node().played() else {
                        continue;
                    };
                    record(step.position_before(), Some(played));
                    if line.peek().is_none() {
                        record(&step.position_after(), None);
                    }
                }
            }
        }
        *index = lines.map_or(Repertoire::Scan, Repertoire::Indexed);
        Ok(matches)
    }

    /// Visits the matching games after those that an index covers.
    pub(super) fn visit_positions(
        &self,
        target: &ChessPosition,
        covered: Covered,
        tag_rows: Option<&Range<usize>>,
        years: Option<&RangeInclusive<u16>>,
        mut visit: impl FnMut(u64, &PositionRecord, &Occurrence),
    ) -> Result<(), OpenError> {
        let mut line = Vec::new();
        let mut matches = 0;
        let mut number = covered.games;
        let mut decoder = self.decoder_after(covered)?;
        loop {
            let keep_tags = tag_rows.is_none_or(|page| page.contains(&matches));
            let Some(record) = decoder.next_position(target, &mut line, keep_tags, years)? else {
                return Ok(());
            };
            number += 1;
            if let Some(found) = &record.found {
                visit(number, &record, found);
                matches += 1;
            }
        }
    }

    /// Reads these games in ascending order with several readers.
    pub(super) fn read_shares<T: Send>(
        &self,
        numbers: &[u64],
        read: impl Fn(&mut GameReader<'_>, u64) -> Result<Option<T>, OpenError> + Sync,
    ) -> Result<Vec<T>, OpenError> {
        let shares: Vec<_> = numbers
            .chunks(numbers.len().div_ceil(2 * READERS).max(16))
            .collect();
        let found = read_together(&shares, |share| {
            let mut games = GameReader::new(self);
            let read = share
                .iter()
                .filter_map(|number| read(&mut games, *number).transpose());
            read.collect::<Result<Vec<_>, _>>()
                .map_err(|error| match error {
                    OpenError::Read(error) => error,
                    OpenError::NotDatabase | OpenError::Version { .. } | OpenError::Damaged => {
                        damaged()
                    }
                })
        })?;
        Ok(found.into_iter().flatten().collect())
    }
}

/// Reads single games in ascending order.
pub(super) struct GameReader<'a> {
    database: &'a Database,
    /// The game that this decoder reads next.
    near: Option<(u64, Decoder<'a>)>,
}

impl<'a> GameReader<'a> {
    pub(super) fn new(database: &'a Database) -> Self {
        Self {
            database,
            near: None,
        }
    }

    /// The decoder at this zero-based number. The caller reads the row and the main line of
    /// exactly this game.
    pub(super) fn at(&mut self, number: u64) -> Result<&mut Decoder<'a>, OpenError> {
        self.reach(number, Decoder::skip_position)
    }

    /// Like [`Self::at`], for a caller that also reads the annotations of each game.
    pub(super) fn annotated_at(&mut self, number: u64) -> Result<&mut Decoder<'a>, OpenError> {
        self.reach(number, Decoder::skip_stored_game)
    }

    fn reach(
        &mut self,
        number: u64,
        skip: impl Fn(&mut Decoder<'a>) -> io::Result<()>,
    ) -> Result<&mut Decoder<'a>, OpenError> {
        let next = self.near.as_ref().map(|(next, _)| *next);
        if next.is_none_or(|next| !(next..next + BLOCK_GAMES).contains(&number)) {
            let (first, location) = self.database.near(number);
            // Without an index the games before this one may be passed already.
            if next.is_none_or(|next| !(first..=number).contains(&next)) {
                let decoder = Decoder::for_few_games(self.database, first, location)?;
                self.near = Some((first, decoder));
            }
        }
        let (next, decoder) = self.near.as_mut().ok_or(OpenError::Damaged)?;
        for _ in *next..number {
            skip(decoder)?;
        }
        *next = number + 1;
        Ok(decoder)
    }
}
