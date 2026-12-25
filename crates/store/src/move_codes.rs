//! Writes a move in one byte, as its number among those that the pieces of its position can reach.
//!
//! The pieces of the side to move come in the order of their squares (a1 = 0, h1 = 7, h8 = 63) and
//! the squares that each can reach in the same order. Whether the king would be in check does not
//! matter, so that neither writing nor reading a move needs the list of legal ones. A pawn reaches
//! the free squares before it and the pieces that it can take, and the en passant square of the
//! position if it attacks that. On the last rank it reaches each square four times, for a knight,
//! a bishop, a rook and a queen. A king also reaches its rooks that can still castle.

use std::io;

use shakmaty::{Bitboard, Chess, EnPassantMode, Position, Square};

use crate::codec::damaged;

/// The code of a null move. No position has as many moves as this.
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

/// The number of a move among those of the position, as games store it.
pub(super) fn code_of(word: u16, position: &Chess) -> io::Result<u8> {
    if word == u16::MAX {
        return Ok(NULL_MOVE);
    }
    let wanted = Square::new(u32::from(word & 63));
    let to = 1_u64 << ((word >> 6) & 63);
    let mut code = 0;
    for (from, squares, promotes) in reach(position) {
        if from != wanted {
            code += squares.0.count_ones() * if promotes { 4 } else { 1 };
            continue;
        }
        if squares.0 & to == 0 {
            return Err(damaged());
        }
        let before = (squares.0 & (to - 1)).count_ones();
        code += if promotes {
            before * 4 + u32::from(word >> 12) - 2
        } else {
            before
        };
        return u8::try_from(code)
            .ok()
            .filter(|code| *code != NULL_MOVE)
            .ok_or_else(damaged);
    }
    Err(damaged())
}

/// The squares and the promotion of the move with this number.
pub(super) fn word_of(code: u8, position: &Chess) -> io::Result<u16> {
    if code == NULL_MOVE {
        return Ok(u16::MAX);
    }
    let mut left = u32::from(code);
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

    use shakmaty::CastlingMode;
    use shakmaty::fen::Fen;

    use super::*;
    use crate::codec::{legal_move, write_move};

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
                let word = word_of(codes[codes.len() - 1], &position)?;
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
    fn a_code_beyond_the_moves_of_the_position_is_damage() {
        // The king reaches its two rooks, so there are two more codes than moves.
        let start = Chess::new();
        assert_eq!(word_of(0, &start).unwrap(), 1 | 16 << 6);
        assert_eq!(word_of(21, &start).unwrap(), 15 | 31 << 6);
        for code in [22, 254] {
            assert!(word_of(code, &start).is_err());
        }
    }
}
