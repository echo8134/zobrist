//! Writes a move in one byte, as its number among those that the pieces of its position can reach.
//!
//! The pieces of the side to move come in the order of their squares (a1 = 0, h1 = 7, h8 = 63) and
//! the squares that each can reach in the same order. Whether the king would be in check does not
//! matter, so that neither writing nor reading a move needs the list of legal ones. A pawn reaches
//! the free squares before it and the pieces that it can take, and the en passant square of the
//! position if it attacks that. On the last rank it reaches each square four times, for a knight,
//! a bishop, a rook and a queen. A king also reaches its rooks that can still castle.
//!
//! The numbers from 255 on take a second byte. Only a set-up position with dozens of queens has them.

use std::io::{self, Read};

use shakmaty::{Bitboard, Chess, EnPassantMode, Position, Square};

use crate::codec::damaged;
use crate::read_bytes;

/// The byte of a null move. Where the pieces reach more than 255 moves, a second byte follows, for
/// a null move or for one of the numbers from 255 on.
const ESCAPE: u8 = u8::MAX;
const NULL_MOVE: u8 = u8::MAX;

/// The squares that the piece on each square of the side to move can reach, without a look at
/// checks. The order of the pieces and squares decides the codes of the moves.
fn reach(position: &Chess) -> impl Iterator<Item = (Square, Bitboard, bool)> {
    let board = position.board();
    let color = position.turn();
    let own = board.by_color(color);
    let occupied = board.occupied();
    let enemies = board.by_color(!color);
    let en_passant = position
        .ep_square(EnPassantMode::Always)
        .map_or(Bitboard::EMPTY, Bitboard::from_square);
    let rooks = position.castles().castling_rights() & own;
    let pawns = board.pawns();
    let kings = board.kings();
    let last = color.fold_wb(0xff << 56, 0xff);
    let double = color.fold_wb(0xff << 24, 0xff << 32);
    own.into_iter().map(move |from| {
        let attacked = board.attacks_from(from);
        if pawns.contains(from) {
            let bit = 1_u64 << u32::from(from);
            let push = |from: u64| color.fold_wb(from << 8, from >> 8) & !occupied.0;
            let once = push(bit);
            let pushes = once | push(once) & double;
            let to = attacked & (enemies | en_passant) | Bitboard(pushes);
            (from, to, to.0 & last != 0)
        } else if kings.contains(from) {
            (from, attacked & !own | rooks, false)
        } else {
            (from, attacked & !own, false)
        }
    })
}

/// Writes a move, whose number is among those of the position.
pub(super) fn write_word(output: &mut Vec<u8>, word: u16, position: &Chess) -> io::Result<()> {
    if word == u16::MAX {
        output.push(ESCAPE);
        if count(position) > u32::from(ESCAPE) {
            output.push(NULL_MOVE);
        }
        return Ok(());
    }
    let number = number_of(word, position)?;
    match number.checked_sub(u32::from(ESCAPE)) {
        None => output.push(u8::try_from(number).map_err(|_| damaged())?),
        Some(above) => {
            let above = u8::try_from(above).ok().filter(|above| *above != NULL_MOVE);
            output.extend([ESCAPE, above.ok_or_else(damaged)?]);
        }
    }
    Ok(())
}

/// Reads a move that was written for this position.
pub(super) fn read_word(input: &mut impl Read, position: &Chess) -> io::Result<u16> {
    let [code] = read_bytes(input)?;
    if code != ESCAPE {
        return word_of(u32::from(code), position);
    }
    // Hardly any move gets here, so the usual ones need no look at the whole position.
    if count(position) <= u32::from(ESCAPE) {
        return Ok(u16::MAX);
    }
    match read_bytes(input)? {
        [NULL_MOVE] => Ok(u16::MAX),
        [above] => word_of(u32::from(ESCAPE) + u32::from(above), position),
    }
}

/// How many moves the pieces can reach.
fn count(position: &Chess) -> u32 {
    let each = reach(position);
    each.map(|(_, squares, promotes)| squares.0.count_ones() * if promotes { 4 } else { 1 })
        .sum()
}

/// The number of a move among those of the position.
fn number_of(word: u16, position: &Chess) -> io::Result<u32> {
    let wanted = Square::new(u32::from(word & 63));
    let to = 1_u64 << ((word >> 6) & 63);
    let mut number = 0;
    for (from, squares, promotes) in reach(position) {
        if from != wanted {
            number += squares.0.count_ones() * if promotes { 4 } else { 1 };
            continue;
        }
        if squares.0 & to == 0 {
            return Err(damaged());
        }
        let before = (squares.0 & (to - 1)).count_ones();
        return Ok(number
            + if promotes {
                before * 4 + u32::from(word >> 12) - 2
            } else {
                before
            });
    }
    Err(damaged())
}

/// The squares and the promotion of the move with this number.
fn word_of(number: u32, position: &Chess) -> io::Result<u16> {
    let mut left = number;
    for (from, squares, promotes) in reach(position) {
        let each = if promotes { 4 } else { 1 };
        let count = squares.0.count_ones() * each;
        if left >= count {
            left -= count;
            continue;
        }
        let mut squares = squares.0;
        for _ in 0..left / each {
            squares &= squares - 1;
        }
        let to = u16::try_from(squares.trailing_zeros()).map_err(|_| damaged())?;
        let promotion = if promotes { left % 4 + 2 } else { 0 };
        let promotion = u16::try_from(promotion).map_err(|_| damaged())?;
        return Ok(u16::from(from) | to << 6 | promotion << 12);
    }
    Err(damaged())
}

#[cfg(test)]
mod tests {
    use std::error::Error;

    use shakmaty::fen::Fen;
    use shakmaty::{CastlingMode, PositionError};

    use super::*;
    use crate::codec::{legal_move, write_move};

    /// The queens have 259 moves here.
    const QUEENS: &str = "knQ1QQQQ/pp5Q/QQ5Q/3Q3Q/Q6Q/Q6Q/Q6Q/QQQQQQQK w - - 0 1";

    #[test]
    fn every_legal_move_comes_back_from_its_own_code() -> Result<(), Box<dyn Error>> {
        let standard = CastlingMode::Standard;
        for (fen, mode, moves) in [
            (
                "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
                standard,
                20,
            ),
            (
                "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1",
                standard,
                48,
            ),
            // En passant, for either side, and once with a pinned pawn.
            ("4k3/8/8/3pPp2/8/8/8/4K3 w - f6 0 1", standard, 7),
            ("4k3/8/8/8/3pP3/8/8/4K3 b - e3 0 1", standard, 7),
            ("8/8/8/K2pP2r/8/8/8/4k3 w - d6 0 1", standard, 6),
            // Promotions with and without a capture.
            ("1n2k3/P7/8/8/8/8/6p1/4K2R b K - 0 1", standard, 16),
            ("1n2k3/P7/8/8/8/8/6p1/4K2R w K - 0 1", standard, 21),
            // In Chess960, the king may stand beside its rook or castle without moving.
            (
                "1rk1r3/pppppppp/8/8/8/8/PPPPPPPP/1RK1R3 w EBeb - 0 1",
                CastlingMode::Chess960,
                24,
            ),
            ("k7/8/8/8/8/8/8/5K1R w H - 0 1", CastlingMode::Chess960, 14),
            // The most moves that any known position has.
            (
                "R6R/3Q4/1Q4Q1/4Q3/2Q4Q/Q4Q2/pp1Q4/kBNN1KB1 w - - 0 1",
                standard,
                218,
            ),
        ] {
            let position: Chess = fen.parse::<Fen>()?.into_position(mode)?;
            let legal = position.legal_moves();
            assert_eq!(legal.len(), moves, "{fen}");
            let mut codes = Vec::new();
            for played in legal.into_iter().map(Some).chain([None]) {
                write_move(&mut codes, played, &position)?;
                let word = read_word(&mut &codes[codes.len() - 1..], &position)?;
                assert_eq!(legal_move(word, &position)?, played, "{fen}");
            }
            assert_eq!(codes.last(), Some(&255));
            codes.sort_unstable();
            codes.dedup();
            assert_eq!(codes.len(), moves + 1, "{fen}");
        }
        Ok(())
    }

    #[test]
    fn moves_beyond_one_byte_take_a_second_one() -> Result<(), Box<dyn Error>> {
        let fen: Fen = QUEENS.parse()?;
        let position: Chess = fen
            .into_position(CastlingMode::Standard)
            .or_else(PositionError::ignore_too_much_material)?;
        let legal = position.legal_moves();
        assert_eq!(legal.len(), 259);
        let mut long = 0;
        for played in legal.into_iter().map(Some).chain([None]) {
            let mut code = Vec::new();
            write_move(&mut code, played, &position)?;
            long += usize::from(code.len() == 2);
            let mut left = code.as_slice();
            let word = read_word(&mut left, &position)?;
            assert_eq!(legal_move(word, &position)?, played);
            assert_eq!(left, []);
        }
        assert_eq!(long, 5);
        assert!(read_word(&mut &[255, 254][..], &position).is_err());
        assert!(read_word(&mut &[255][..], &position).is_err());
        Ok(())
    }

    #[test]
    fn a_code_beyond_the_moves_of_the_position_is_damage() {
        // The king reaches its two rooks, so there are two more codes than moves.
        let start = Chess::new();
        let read = |code: u8| read_word(&mut &[code][..], &start);
        assert_eq!(read(0).unwrap(), 1 | 16 << 6);
        assert_eq!(read(21).unwrap(), 15 | 31 << 6);
        for code in [22, 254] {
            assert!(read(code).is_err());
        }
    }
}
