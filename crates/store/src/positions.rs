//! A source-local candidate filter. Only replay and Chess equality can produce a match.

use std::collections::{HashMap, HashSet};
use std::ops::{Range, RangeInclusive};
use std::sync::{Mutex, OnceLock, PoisonError};

use shakmaty::{Chess, EnPassantMode, Position, zobrist::Zobrist64};
use zobrist_core::game::Move;

use crate::codec::{Occurrence, PositionRecord};
use crate::{Database, OpenError, POSITION_STRIDE};

const BUDGET: usize = 64 * 1024 * 1024;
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
    fn new(games: u64) -> Self {
        let count = usize::try_from(games)
            .unwrap_or(usize::MAX)
            .min(BUDGET / PAWN_BYTES);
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
                let remaining = u16::from_le_bytes([bytes[0], bytes[1]]);
                if remaining & !required != 0 {
                    return None;
                }
                // After n departures the first n pawns must all be absent, in any move order.
                for step in 0..required.count_zeros().min(6) as usize {
                    let pawn = (bytes[2 + step / 2] >> ((step % 2) * 4)) & 15;
                    if required & (1 << pawn) != 0 {
                        return None;
                    }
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

fn home_pawns(position: &Chess) -> u16 {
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

pub(super) struct Signature<'a> {
    bytes: &'a mut [u8],
    previous: u16,
    next_hash: Option<Zobrist64>,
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

    pub(super) fn visit_positions(
        &self,
        target: &Chess,
        tag_rows: Option<&Range<usize>>,
        years: Option<&RangeInclusive<u16>>,
        mut visit: impl FnMut(u64, &PositionRecord, &Occurrence, &[u8]),
    ) -> Result<(), OpenError> {
        let mut line = Vec::new();
        let mut matches = 0;
        let keep_tags = |row| tag_rows.is_none_or(|page| page.contains(&row));
        let index = &self.positions;
        if index.ready.get().is_none() {
            let _guard = index.build.lock().unwrap_or_else(PoisonError::into_inner);
            if index.ready.get().is_none() {
                // Answer the first query during construction. Publish only after all
                // main lines and part boundaries have been validated successfully.
                let mut signatures = Signatures::new(self.game_count());
                let mut games = signatures.bytes.chunks_exact_mut(signatures.width);
                let mut decoder = self.decoder()?;
                let blocks = usize::try_from(self.game_count().div_ceil(POSITION_STRIDE))
                    .map_err(|_| OpenError::Damaged)?;
                let mut locations = Vec::with_capacity(blocks);
                for number in 0..self.game_count() {
                    if number.is_multiple_of(POSITION_STRIDE) {
                        locations.push(decoder.location());
                    }
                    let mut signature = Signature {
                        bytes: games.next().unwrap_or_default(),
                        previous: u16::MAX,
                        next_hash: None,
                    };
                    let record = decoder
                        .next_position(
                            target,
                            &mut line,
                            Some(&mut signature),
                            keep_tags(matches),
                            years,
                        )?
                        .ok_or(OpenError::Damaged)?;
                    if let Some(found) = &record.found {
                        visit(number + 1, &record, found, &line);
                        matches += 1;
                    }
                }
                if decoder
                    .next_position(target, &mut line, None, false, years)?
                    .is_some()
                {
                    return Err(OpenError::Damaged);
                }
                self.finish_move_validation(locations, decoder.saw_annotations());
                index.ready.get_or_init(|| signatures);
                return Ok(());
            }
        }
        let signatures = index.ready.get().ok_or(OpenError::Damaged)?;
        let mut decoder = self.decoder()?;
        let mut next = 0;
        for number in signatures.candidates(target, self.game_count()) {
            if number - next >= POSITION_STRIDE {
                next = number - number % POSITION_STRIDE;
                decoder = self.decoder_at(next)?;
            }
            for _ in next..number {
                decoder.skip_position()?;
            }
            let record = decoder
                .next_position(target, &mut line, None, keep_tags(matches), years)?
                .ok_or(OpenError::Damaged)?;
            if let Some(found) = &record.found {
                visit(number + 1, &record, found, &line);
                matches += 1;
            }
            next = number + 1;
        }
        Ok(())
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
