//! Per-game Bloom filters rule out candidates. Only replay and position equality establish a match.

use std::cmp::Reverse;
use std::collections::HashMap;
use std::io::BufRead;

use shakmaty::{Chess, EnPassantMode, Position, san::SanPlus, uci::UciMove, zobrist::Zobrist64};
use zobrist_core::game::Move;

use crate::{Database, OpenError, codec};

const BUDGET: usize = 64 * 1024 * 1024;

/// One continuation from the requested position.
#[derive(Debug, PartialEq, Eq)]
pub struct DatabaseMove {
    /// Standard algebraic notation, including check and mate.
    pub san: String,
    /// Games continuing with this move.
    pub games: usize,
}

/// The first occurrence of a position in each matching main line.
#[derive(Debug, PartialEq, Eq)]
pub struct PositionMatches {
    /// Includes games ending at the position.
    pub total: usize,
    /// Most played first, with ties in notation order.
    pub moves: Vec<DatabaseMove>,
}

fn probes(hash: Zobrist64, width: usize) -> [usize; 4] {
    let bytes = hash.0.to_le_bytes();
    std::array::from_fn(|index| {
        let start = 2 * index;
        let value = usize::from(u16::from_le_bytes([bytes[start], bytes[start + 1]]));
        (value * (width * 8)) >> 16
    })
}

impl Database {
    /// Searches only played main lines, ignoring move clocks and annotation variations.
    pub fn search_position(&mut self, target: &Chess) -> Result<PositionMatches, OpenError> {
        let games = usize::try_from(self.game_count()).map_err(|_| OpenError::Damaged)?;
        let width = (BUDGET / games.max(1)).min(128);
        // A failed scan must not leave a partial filter that could hide a game.
        let building = self.positions.is_none();
        let mut filters = self
            .positions
            .take()
            .unwrap_or_else(|| vec![0; width * games]);
        let required = probes(target.zobrist_hash(EnPassantMode::Legal), width);
        let [mut headers, mut moves, mut starts, ..] = self.readers();
        let mut move_index = 0;
        let mut total = 0;
        let mut counts = HashMap::new();
        for number in 0..games {
            let (count, _, flags) = codec::read_header(&mut headers, &mut move_index)?;
            let mut position = codec::read_start(&mut starts, flags)?;
            let filter = &mut filters[number * width..(number + 1) * width];
            if !building
                && width > 0
                && required
                    .iter()
                    .any(|bit| filter[bit / 8] & (1 << (bit % 8)) == 0)
            {
                skip(&mut moves, count)?;
                continue;
            }
            let mut found = false;
            let mut next_hash = None;
            for ply in 0..=count {
                let next = if ply == count {
                    None
                } else {
                    let coordinates = codec::read_coordinates(&mut moves)?;
                    Some(if coordinates == UciMove::Null {
                        Move::Null
                    } else {
                        Move::Legal(
                            coordinates
                                .to_move(&position)
                                .map_err(|_| OpenError::Damaged)?,
                        )
                    })
                };
                if building && width > 0 {
                    let hash =
                        next_hash.unwrap_or_else(|| position.zobrist_hash(EnPassantMode::Legal));
                    for bit in probes(hash, width) {
                        filter[bit / 8] |= 1 << (bit % 8);
                    }
                    next_hash = match next {
                        Some(Move::Legal(played)) => {
                            position.update_zobrist_hash(hash, played, EnPassantMode::Legal)
                        }
                        Some(Move::Null) | None => None,
                    };
                }
                if !found && position == *target {
                    total += 1;
                    if let Some(played) = next {
                        *counts.entry(played).or_default() += 1;
                        if !building {
                            skip(&mut moves, count - ply - 1)?;
                            break;
                        }
                    }
                    found = true;
                }
                match next {
                    Some(Move::Legal(played)) => position.play_unchecked(played),
                    Some(Move::Null) => {
                        position = position.swap_turn().map_err(|_| OpenError::Damaged)?;
                    }
                    None => break,
                }
            }
        }
        if !starts.fill_buf()?.is_empty() || !moves.fill_buf()?.is_empty() {
            return Err(OpenError::Damaged);
        }
        self.positions = Some(filters);
        let mut moves: Vec<_> = counts
            .into_iter()
            .map(|(played, games)| DatabaseMove {
                san: match played {
                    Move::Legal(legal) => SanPlus::from_move(target.clone(), legal).to_string(),
                    Move::Null => "--".to_owned(),
                },
                games,
            })
            .collect();
        moves.sort_unstable_by(|a, b| (Reverse(a.games), &a.san).cmp(&(Reverse(b.games), &b.san)));
        Ok(PositionMatches { total, moves })
    }
}

fn skip(moves: &mut impl BufRead, count: u64) -> Result<(), OpenError> {
    let mut bytes = usize::try_from(count)
        .ok()
        .and_then(|length| length.checked_mul(2))
        .ok_or(OpenError::Damaged)?;
    while bytes > 0 {
        let available = moves.fill_buf()?.len().min(bytes);
        if available == 0 {
            return Err(OpenError::Damaged);
        }
        moves.consume(available);
        bytes -= available;
    }
    Ok(())
}
