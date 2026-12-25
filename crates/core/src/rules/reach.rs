//! Which squares a piece reaches from where it stands. Everything that never changes is counted
//! out at compile time.

use super::square::{Color, Square, Squares};

/// The files and ranks that one step along each line leads on. The first four lead to squares
/// with higher numbers and the last four back.
const STEPS: [(i8, i8); 8] = [
    (0, 1),
    (1, 0),
    (1, 1),
    (-1, 1),
    (0, -1),
    (-1, 0),
    (-1, -1),
    (1, -1),
];
/// The places in [`STEPS`] that a rook uses.
const STRAIGHT: [usize; 4] = [0, 1, 4, 5];
/// The places in [`STEPS`] that a bishop uses.
const DIAGONAL: [usize; 4] = [2, 3, 6, 7];

/// The squares from each square to the edge of the board, by direction.
static LINES: [[u64; 64]; 8] = {
    let mut lines = [[0; 64]; 8];
    let mut direction = 0;
    while direction < 8 {
        let (files, ranks) = STEPS[direction];
        let mut from = 0;
        while from < 64 {
            let mut to = moved(from, files, ranks);
            while let Some(square) = to {
                lines[direction][from] |= 1 << square;
                to = moved(square, files, ranks);
            }
            from += 1;
        }
        direction += 1;
    }
    lines
};

static KNIGHT: [u64; 64] = single_steps([
    (1, 2),
    (2, 1),
    (2, -1),
    (1, -2),
    (-1, -2),
    (-2, -1),
    (-2, 1),
    (-1, 2),
]);
static KING: [u64; 64] = single_steps(STEPS);
/// The captures of a white and a black pawn.
static PAWN: [[u64; 64]; 2] = [
    single_steps([(-1, 1), (1, 1)]),
    single_steps([(-1, -1), (1, -1)]),
];

const fn moved(from: usize, files: i8, ranks: i8) -> Option<usize> {
    let file = (from % 8).checked_add_signed(files as isize);
    let rank = (from / 8).checked_add_signed(ranks as isize);
    match (file, rank) {
        (Some(file), Some(rank)) if file < 8 && rank < 8 => Some(rank * 8 + file),
        _ => None,
    }
}

const fn single_steps<const N: usize>(steps: [(i8, i8); N]) -> [u64; 64] {
    let mut reached = [0; 64];
    let mut from = 0;
    while from < 64 {
        let mut step = 0;
        while step < N {
            if let Some(to) = moved(from, steps[step].0, steps[step].1) {
                reached[from] |= 1 << to;
            }
            step += 1;
        }
        from += 1;
    }
    reached
}

/// Follows the lines up to the first occupied square, which is reached as well.
fn along(directions: [usize; 4], from: Square, occupied: Squares) -> Squares {
    let from = usize::from(from.index());
    let [up, right, down, left] = directions;
    let mut reached = 0;
    for direction in [up, right] {
        let line = LINES[direction][from];
        // From h8 no line leads up, so a line without an obstacle loses nothing.
        let obstacle = (line & occupied.bits()) | 1 << 63;
        reached |= line ^ LINES[direction][obstacle.trailing_zeros() as usize];
    }
    for direction in [down, left] {
        let line = LINES[direction][from];
        // The same holds for a1 and the lines down.
        let obstacle = (line & occupied.bits()) | 1;
        reached |= line ^ LINES[direction][obstacle.ilog2() as usize];
    }
    Squares::from_bits(reached)
}

pub(super) fn rook(from: Square, occupied: Squares) -> Squares {
    along(STRAIGHT, from, occupied)
}

pub(super) fn bishop(from: Square, occupied: Squares) -> Squares {
    along(DIAGONAL, from, occupied)
}

pub(super) fn knight(from: Square) -> Squares {
    Squares::from_bits(KNIGHT[usize::from(from.index())])
}

pub(super) fn king(from: Square) -> Squares {
    Squares::from_bits(KING[usize::from(from.index())])
}

/// The squares on which a pawn can capture.
pub(super) fn pawn(color: Color, from: Square) -> Squares {
    let side = match color {
        Color::White => 0,
        Color::Black => 1,
    };
    Squares::from_bits(PAWN[side][usize::from(from.index())])
}

/// The squares to which a pawn can go without capturing.
pub(super) fn pawn_steps(color: Color, from: Square, occupied: Squares) -> Squares {
    let ahead = |squares: Squares| {
        let bits = squares.bits();
        let moved = match color {
            Color::White => bits << 8,
            Color::Black => bits >> 8,
        };
        Squares::from_bits(moved).without(occupied)
    };
    let one = ahead(Squares::only(from));
    if from.rank() == color.pawn_rank() {
        one | ahead(one)
    } else {
        one
    }
}

/// The whole line from a square through another one to the edge, without the first square.
/// Nothing if no rook and no bishop could follow it.
pub(super) fn line_through(from: Square, through: Square) -> Squares {
    let lines = LINES
        .iter()
        .map(|lines| Squares::from_bits(lines[usize::from(from.index())]));
    lines
        .into_iter()
        .find(|line| line.contains(through))
        .unwrap_or(Squares::NONE)
}

/// The squares between two squares on one line. Nothing if they are on no common line.
pub(super) fn between(one: Square, other: Square) -> Squares {
    line_through(one, other) & line_through(other, one)
}
