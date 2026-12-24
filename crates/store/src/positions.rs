//! A source-local candidate filter. Only replay and Chess equality can produce a match.

use std::collections::{HashMap, HashSet};
use std::ops::{Range, RangeInclusive};
use std::sync::{Mutex, OnceLock, PoisonError};
use std::thread;

use shakmaty::{Chess, EnPassantMode, Position, zobrist::Zobrist64};
use zobrist_core::game::Move;

use crate::codec::{Decoder, Dictionary, Location, Occurrence, PositionRecord, damaged};
use crate::index_file::{READERS, read_together};
use crate::{Database, OpenError, POSITION_STRIDE};

const BUDGET: usize = 64 * 1024 * 1024;
/// Games that one thread replays at a time, unless the collection is large.
const SPAN_GAMES: usize = 8192;
const PAWN_BYTES: usize = 5;
const MAX_REPERTOIRE_POSITIONS: usize = 100_000;

#[derive(Debug, Default)]
pub(super) struct PositionIndex {
    build: Mutex<()>,
    ready: OnceLock<Signatures>,
    repertoire: Mutex<Repertoire>,
}

#[derive(Debug, Default)]
enum Repertoire {
    #[default]
    Unread,
    Indexed(HashMap<Chess, Vec<shakmaty::Move>>),
    Scan,
}

#[derive(Debug)]
struct Signatures {
    width: usize,
    bytes: Vec<u8>,
}

impl Signatures {
    fn new(database: &Database) -> Self {
        let games = usize::try_from(database.game_count()).unwrap_or(usize::MAX);
        let count = games.min(BUDGET / PAWN_BYTES);
        // A tiny Bloom filter saturates so quickly it is not worth hashing the line.
        let width = match (BUDGET / count.max(1)).min(PAWN_BYTES + 128) {
            available if available < PAWN_BYTES + 16 => PAWN_BYTES,
            available => available,
        };
        Self {
            width,
            bytes: vec![0; width * count],
        }
    }

    /// Validates every main line and fills the filters on all cores.
    fn fill(&mut self, database: &Database, locations: &[Location]) -> Result<(), OpenError> {
        let threads = thread::available_parallelism().map_or(1, usize::from);
        let games = usize::try_from(database.game_count()).map_err(|_| OpenError::Damaged)?;
        // Several spans per thread even out games of different lengths and cores of different
        // speeds.
        let length = SPAN_GAMES * games.div_ceil(SPAN_GAMES).div_ceil(8 * threads).max(1);
        let width = self.width;
        let mut bytes = self.bytes.chunks_mut(length * width);
        let spans: Vec<_> = (0..games)
            .step_by(length)
            .map(|first| Span {
                first: first as u64,
                end: games.min(first + length) as u64,
                bytes: bytes.next().unwrap_or_default(),
            })
            .collect();
        let threads = threads.min(spans.len());
        let spans = Mutex::new(spans.into_iter());
        let work = || {
            loop {
                let span = spans.lock().unwrap_or_else(PoisonError::into_inner).next();
                let Some(span) = span else {
                    return Ok(());
                };
                if let Err(error) = span.replay(database, locations, width) {
                    // One damaged game refuses the collection. Leave nothing for the others.
                    spans
                        .lock()
                        .unwrap_or_else(PoisonError::into_inner)
                        .by_ref()
                        .for_each(drop);
                    return Err(error);
                }
            }
        };
        thread::scope(|scope| {
            // Where no more threads can be started, the running ones take all the spans.
            let others: Vec<_> = (1..threads)
                .map_while(|_| thread::Builder::new().spawn_scoped(scope, work).ok())
                .collect();
            work()?;
            for other in others {
                other
                    .join()
                    .unwrap_or_else(|panic| std::panic::resume_unwind(panic))?;
            }
            Ok(())
        })
    }

    fn candidates(&self, target: &Chess, count: u64) -> impl Iterator<Item = u64> + '_ {
        let required = home_pawns(target);
        let probes = (self.width > PAWN_BYTES).then(|| {
            probes(
                target.zobrist_hash(EnPassantMode::Legal),
                self.width - PAWN_BYTES,
            )
        });
        let indexed = self.bytes.len() / self.width;
        self.bytes
            .chunks_exact(self.width)
            .enumerate()
            .filter_map(move |(number, bytes)| {
                if !pawn_candidate(bytes, required) {
                    return None;
                }
                if probes.is_some_and(|bits| {
                    bits.iter()
                        .any(|bit| bytes[PAWN_BYTES + bit / 8] & (1 << (bit % 8)) == 0)
                }) {
                    return None;
                }
                Some(number as u64)
            })
            .chain(indexed as u64..count)
    }
}

fn pawn_candidate(bytes: &[u8], required: u16) -> bool {
    let remaining = u16::from_le_bytes([bytes[0], bytes[1]]);
    if remaining & !required != 0 {
        return false;
    }
    // After n departures the first n pawns must all be absent, in any move order.
    for step in 0..required.count_zeros().min(6) as usize {
        let pawn = (bytes[2 + step / 2] >> ((step % 2) * 4)) & 15;
        if required & (1 << pawn) != 0 {
            return false;
        }
    }
    true
}

pub(super) fn home_pawns(position: &Chess) -> u16 {
    let board = position.board();
    let white = (board.pawns() & board.white()).0.to_le_bytes()[1];
    let black = (board.pawns() & board.black()).0.to_le_bytes()[6];
    u16::from_le_bytes([white, black])
}

// Use spare space for a Bloom filter. Large sources retain the pawn test even when
// there are too few bits to distinguish all their positions with a Bloom filter.
fn probes(hash: Zobrist64, bytes: usize) -> [usize; 4] {
    let hash = hash.0.to_le_bytes();
    std::array::from_fn(|index| {
        let start = 2 * index;
        let value = usize::from(u16::from_le_bytes([hash[start], hash[start + 1]]));
        (value * (bytes * 8)) >> 16
    })
}

/// A run of games that one thread replays, with its share of the filters.
struct Span<'a> {
    first: u64,
    end: u64,
    bytes: &'a mut [u8],
}

pub(super) struct Signature<'a> {
    bytes: &'a mut [u8],
    previous: u16,
    next_hash: Option<Zobrist64>,
}

impl Span<'_> {
    fn replay(
        self,
        database: &Database,
        locations: &[Location],
        width: usize,
    ) -> Result<(), OpenError> {
        let block =
            usize::try_from(self.first / POSITION_STRIDE).map_err(|_| OpenError::Damaged)?;
        let location = *locations.get(block).ok_or(OpenError::Damaged)?;
        let mut decoder = Decoder::new(database, self.first, location)?;
        let mut games = self.bytes.chunks_exact_mut(width);
        for _ in self.first..self.end {
            decoder.sign_main_line(&mut Signature {
                bytes: games.next().unwrap_or_default(),
                previous: u16::MAX,
                next_hash: None,
            })?;
        }
        Ok(())
    }
}

impl Signature<'_> {
    pub(super) fn add(&mut self, position: &Chess, next: Option<Move>) {
        if self.bytes.is_empty() {
            return;
        }
        // A pawn never returns to its home rank. For a setup position, treat all
        // initially missing pawns as having left before the first stored move.
        let current = home_pawns(position);
        let mut removed = self.previous & !current;
        let mut step = self.previous.count_zeros() as usize;
        while removed != 0 && step < 6 {
            let pawn = removed.trailing_zeros().to_le_bytes()[0];
            self.bytes[2 + step / 2] |= pawn << ((step % 2) * 4);
            removed &= removed - 1;
            step += 1;
        }
        self.previous = current;
        self.bytes[..2].copy_from_slice(&current.to_le_bytes());
        if self.bytes.len() > PAWN_BYTES {
            let hash = self
                .next_hash
                .unwrap_or_else(|| position.zobrist_hash(EnPassantMode::Legal));
            for bit in probes(hash, self.bytes.len() - PAWN_BYTES) {
                self.bytes[PAWN_BYTES + bit / 8] |= 1 << (bit % 8);
            }
            // Null moves and ambiguous en passant rights require hashing the new board.
            self.next_hash = match next {
                Some(Move::Legal(played)) => {
                    position.update_zobrist_hash(hash, played, EnPassantMode::Legal)
                }
                Some(Move::Null) | None => None,
            };
        }
    }
}

impl Database {
    /// All continuations in the game trees, including variations and repeated positions.
    pub fn repertoire_moves(&self, target: &Chess) -> Result<Vec<shakmaty::Move>, OpenError> {
        Ok(self
            .repertoire_lines([target])?
            .remove(target)
            .unwrap_or_default())
    }

    /// Continuations for the matching positions, scanning a large collection only once.
    pub fn repertoire_lines<'a>(
        &self,
        targets: impl IntoIterator<Item = &'a Chess>,
    ) -> Result<HashMap<&'a Chess, Vec<shakmaty::Move>>, OpenError> {
        let mut lines = self.repertoire_entries(targets)?;
        lines.retain(|_, moves| !moves.is_empty());
        Ok(lines)
    }

    /// Positions present in any repertoire line, including its final position.
    pub fn repertoire_positions<'a>(
        &self,
        targets: impl IntoIterator<Item = &'a Chess>,
    ) -> Result<impl Iterator<Item = &'a Chess>, OpenError> {
        Ok(self.repertoire_entries(targets)?.into_keys())
    }

    fn repertoire_entries<'a>(
        &self,
        targets: impl IntoIterator<Item = &'a Chess>,
    ) -> Result<HashMap<&'a Chess, Vec<shakmaty::Move>>, OpenError> {
        let mut index = self
            .positions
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
        let mut record = |position: &Chess, next: Option<shakmaty::Move>| {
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
        let mut decoder = self.decoder()?;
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

    /// The filters of this collection, prepared once for all clones by the first caller.
    fn signatures(&self) -> Result<&Signatures, OpenError> {
        let index = &self.positions;
        if let Some(signatures) = index.ready.get() {
            return Ok(signatures);
        }
        let _guard = index.build.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(signatures) = index.ready.get() {
            return Ok(signatures);
        }
        // Finding where the games start takes a fraction of the time that replaying them does.
        let mut decoder = self.decoder()?;
        let mut locations = Vec::new();
        for number in 0..self.game_count() {
            if number.is_multiple_of(POSITION_STRIDE) {
                locations.push(decoder.location());
            }
            decoder.skip_stored_game()?;
        }
        decoder.check_end()?;
        // Publish only after every main line has been validated.
        let mut signatures = Signatures::new(self);
        signatures.fill(self, &locations)?;
        self.indexes.main_lines.get_or_init(|| locations);
        Ok(index.ready.get_or_init(|| signatures))
    }

    /// The zero-based numbers of the games that can have the position, in ascending order. This
    /// needs no index file.
    pub(super) fn position_candidates(
        &self,
        target: &Chess,
    ) -> Result<impl Iterator<Item = u64> + '_, OpenError> {
        Ok(self.signatures()?.candidates(target, self.game_count()))
    }

    /// Visits the matching games from this zero-based number on, which is either zero or the
    /// first game that the index file lacks.
    pub(super) fn visit_positions(
        &self,
        target: &Chess,
        first: u64,
        tag_rows: Option<&Range<usize>>,
        years: Option<&RangeInclusive<u16>>,
        mut visit: impl FnMut(u64, &PositionRecord, &Occurrence),
    ) -> Result<(), OpenError> {
        let mut line = Vec::new();
        let mut matches = 0;
        let keep_tags = |row| tag_rows.is_none_or(|page| page.contains(&row));
        let count = self.game_count();
        let named = self.index.as_ref().and_then(|index| {
            let named = if first < index.games {
                index.games_with(target).ok()?
            } else {
                Vec::new()
            };
            // The tags of many games are read faster from memory.
            if named.len() as u64 > count / 1000 {
                Dictionary::loaded(self).ok()?;
            }
            Some(named.into_iter().chain(index.games..count))
        });
        let candidates: Box<dyn Iterator<Item = u64>> = if let Some(named) = named {
            Box::new(named)
        } else {
            Box::new(self.position_candidates(target)?)
        };
        let mut games = GameReader::new(self);
        for number in candidates {
            let record = games
                .at(number)?
                .next_position(target, &mut line, keep_tags(matches), years)?
                .ok_or(OpenError::Damaged)?;
            if let Some(found) = &record.found {
                visit(number + 1, &record, found);
                matches += 1;
            }
        }
        Ok(())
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

    /// The decoder at this zero-based number. The caller reads exactly this game.
    pub(super) fn at(&mut self, number: u64) -> Result<&mut Decoder<'a>, OpenError> {
        let skipped = |next: u64| number.checked_sub(next);
        self.near
            .take_if(|(next, _)| skipped(*next).is_none_or(|games| games >= POSITION_STRIDE));
        if self.near.is_none() {
            self.near = self.database.decoder_before(number)?;
        }
        if self.near.is_none() {
            // Without an index file, or if it is damaged here, find where the games start.
            self.database.signatures()?;
            self.near = self.database.decoder_before(number)?;
        }
        let (next, decoder) = self.near.as_mut().ok_or(OpenError::Damaged)?;
        for _ in *next..number {
            decoder.skip_position()?;
        }
        *next = number + 1;
        Ok(decoder)
    }
}

#[cfg(test)]
mod tests {
    use shakmaty::{CastlingMode, Chess, fen::Fen};
    use zobrist_core::game::GameBuilder;

    use super::{PAWN_BYTES, Signature, Signatures};

    #[test]
    fn pawn_only_candidates_keep_transpositions_and_the_unindexed_tail() {
        let mut signatures = Signatures {
            width: PAWN_BYTES,
            bytes: vec![0; 3 * PAWN_BYTES],
        };
        let mut games = signatures.bytes.chunks_exact_mut(signatures.width);
        let mut index = |start, moves: &[&str]| {
            let mut signature = Signature {
                bytes: games.next().unwrap(),
                previous: u16::MAX,
                next_hash: None,
            };
            let mut game = GameBuilder::new(Vec::new(), start);
            signature.add(game.position(), None);
            for san in moves {
                game.play(san.parse().unwrap()).unwrap();
                signature.add(game.position(), None);
            }
            game.position().clone()
        };
        let transposed = index(Chess::new(), &["e4", "e6", "d4", "d5"]);
        index(Chess::new(), &["d4", "d5", "e4", "e6"]);
        let custom = index(
            "4k3/8/8/3pP3/8/8/8/4K2R w K d6 0 2"
                .parse::<Fen>()
                .unwrap()
                .into_position(CastlingMode::Standard)
                .unwrap(),
            &["exd6"],
        );
        let mut board = GameBuilder::new(Vec::new(), Chess::new());
        board.play("e4".parse().unwrap()).unwrap();
        let candidates = |target: &Chess| signatures.candidates(target, 4).collect::<Vec<_>>();
        assert_eq!(candidates(board.position()), [0, 3]);
        assert_eq!(candidates(&transposed), [0, 1, 3]);
        assert_eq!(candidates(&custom), [2, 3]);
    }
}
