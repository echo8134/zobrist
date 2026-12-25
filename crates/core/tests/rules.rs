//! The rules of chess as callers use them.

#![expect(
    clippy::unwrap_used,
    reason = "a helper that cannot read its position fails the test"
)]

use zobrist_core::rules::{
    Board, CastlingRules, ChessPosition, Color, Fault, NoSuchSquare, Piece, Square, Squares,
    UnreadableBoard, UnreadablePosition, WrittenPosition,
};

const START: &str = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

fn square(name: &str) -> Square {
    name.parse().unwrap()
}

fn written(fen: &str) -> WrittenPosition {
    fen.parse().unwrap()
}

fn position(fen: &str) -> ChessPosition {
    let written = written(fen);
    written.check(written.castling_rules(), &[]).unwrap()
}

/// The faults of a position under the rules that its castling rights ask for.
fn faults(fen: &str) -> Vec<Fault> {
    let written = written(fen);
    let checked = written.check(written.castling_rules(), &[]);
    checked.map_or_else(|faults| faults, |_| Vec::new())
}

#[test]
fn a_square_has_a_name_a_file_and_a_rank() {
    let e4 = square("e4");
    assert_eq!((e4.file(), e4.rank(), e4.index()), (4, 3, 28));
    assert_eq!(Square::at(4, 3), Some(e4));
    assert_eq!(Square::from_index(63), Some(square("h8")));
    assert_eq!(square("a1").to_string(), "a1");
    for name in ["", "e", "e0", "e9", "i1", "E4", "e4 ", "é1"] {
        assert_eq!(name.parse::<Square>(), Err(NoSuchSquare), "{name:?}");
    }
    assert_eq!(Square::at(8, 0), None);
    assert_eq!(Square::from_index(64), None);
}

#[test]
fn a_set_of_squares_goes_along_the_ranks() {
    let set = Squares::only(square("h8")) | Squares::only(square("b1")) | Squares::on_rank(1);
    let names: Vec<_> = set.into_iter().map(|square| square.to_string()).collect();
    assert_eq!(
        names,
        ["b1", "a2", "b2", "c2", "d2", "e2", "f2", "g2", "h2", "h8"]
    );
    assert_eq!(set.count(), 10);
    assert_eq!(set.first(), Some(square("b1")));
    assert_eq!(set.last(), Some(square("h8")));
    assert_eq!((set & Squares::DARK).count(), 5);
    assert_eq!(set.without(Squares::on_rank(1)).count(), 2);
    assert_eq!(set & !set, Squares::NONE);
    assert_eq!(Squares::NONE.first(), None);
}

#[test]
fn a_board_keeps_one_piece_on_each_square() {
    let mut board = Board::empty();
    for (index, piece) in (0..).zip(Piece::ALL) {
        board.put(Square::at(index, 0).unwrap(), Color::White, piece);
        board.put(Square::at(index, 7).unwrap(), Color::Black, piece);
    }
    assert_eq!(board.to_string(), "pnbrqk2/8/8/8/8/8/8/PNBRQK2");

    board.put(square("a1"), Color::Black, Piece::Queen);
    assert_eq!(board.at(square("a1")), Some((Color::Black, Piece::Queen)));
    assert_eq!(board.all(Piece::Pawn), Squares::only(square("a8")));
    assert_eq!(board.pieces(Color::Black, Piece::Queen).count(), 2);
    assert_eq!(board.of(Color::White).count(), 5);

    board.clear(square("a1"));
    assert_eq!(board.at(square("a1")), None);
    assert_eq!(board.to_string(), "pnbrqk2/8/8/8/8/8/8/1NBRQK2");
    assert_eq!(board.mirrored().to_string(), "1nbrqk2/8/8/8/8/8/8/PNBRQK2");
}

#[test]
fn a_board_reads_eight_ranks_of_eight_squares() {
    let read = |text: &str| text.parse::<Board>().map(|board| board.to_string());
    assert_eq!(read("8/8/8/8/8/8/8/Kk6").unwrap(), "8/8/8/8/8/8/8/Kk6");
    assert_eq!(read("8/8/8/8/8/8/8/K~k~42").unwrap(), "8/8/8/8/8/8/8/Kk6");
    for text in [
        "",
        "8/8/8/8/8/8/8",
        "8/8/8/8/8/8/8/8/8",
        "8/8/8/8/8/8/8/9",
        "8/8/8/8/8/8/8/80",
        "8/8/8/8/8/8/8/7",
        "8/8/8/8/8/8/8/8K",
        "8/8/8/8/8/8/8/7x",
        "8/8/8/8/8/8/8/~8",
    ] {
        assert_eq!(read(text), Err(UnreadableBoard), "{text:?}");
    }
}

#[test]
fn a_game_starts_from_the_usual_position() {
    assert_eq!(WrittenPosition::start().to_string(), START);
    assert_eq!(written(START), WrittenPosition::start());

    let start = position(START);
    assert_eq!(start.turn(), Color::White);
    assert_eq!(start.castling_rules(), CastlingRules::Standard);
    assert_eq!(start.castling_rooks(), start.board().all(Piece::Rook));
    assert_eq!((start.halfmoves(), start.fullmoves().get()), (0, 1));
    assert!(!start.in_check());
}

#[test]
fn a_fen_can_leave_out_its_last_fields() {
    let kings = "4k3/8/8/8/8/8/8/4K3";
    for (text, read) in [
        ("", " w - - 0 1"),
        (" b", " b - - 0 1"),
        (" b -", " b - - 0 1"),
        (" b - -", " b - - 0 1"),
        (" b - - 5", " b - - 5 1"),
        (" b - - 5 7", " b - - 5 7"),
        ("  b  -  -  05  07 ", " b - - 5 7"),
        ("_b_-_-_5_7", " b - - 5 7"),
        // There is no move 0, and larger counters end at the largest number.
        (" b - - 0 0", " b - - 0 1"),
        (" b - - 0 99999999999", " b - - 0 4294967295"),
        // Fields of Crazyhouse and Three-check.
        ("[Qp] b - - 5 7", " b - - 5 7"),
        ("/Qp b - - 5 7", " b - - 5 7"),
        (" b - - 3+2 5 7", " b - - 5 7"),
        (" b - - 5 7 +0+1", " b - - 5 7"),
    ] {
        let text = format!("{kings}{text}");
        assert_eq!(
            written(&text).to_string(),
            format!("{kings}{read}"),
            "{text}"
        );
    }
    for text in [
        " x - - 0 1",
        " B - - 0 1",
        " w x - 0 1",
        " w KQ- - 0 1",
        " w - e9 0 1",
        " w - E3 0 1",
        " w - - - 1",
        " w - - 0 +1",
        " w - - 0 1 x",
        " w - - 4+0 0 1",
        "[Qx] w - - 0 1",
        "\tw - - 0 1",
    ] {
        let text = format!("{kings}{text}");
        assert_eq!(
            text.parse::<WrittenPosition>(),
            Err(UnreadablePosition),
            "{text}"
        );
    }
    assert_eq!("".parse::<WrittenPosition>(), Err(UnreadablePosition));
}

#[test]
fn a_castling_right_names_a_rook() {
    for (fen, rooks, rules, letters) in [
        (START, "a1 h1 a8 h8", CastlingRules::Standard, "KQkq"),
        (
            "r3k2r/8/8/8/8/8/8/R3K2R w HAha - 0 1",
            "a1 h1 a8 h8",
            CastlingRules::Standard,
            "KQkq",
        ),
        (
            "4k3/8/8/8/8/8/8/R3K2R w Q - 0 1",
            "a1",
            CastlingRules::Standard,
            "Q",
        ),
        (
            "1r2k1r1/8/8/8/8/8/8/4K3 w kq - 0 1",
            "b8 g8",
            CastlingRules::Chess960,
            "kq",
        ),
        // `K` and `Q` mean the outermost rooks, so the inner ones need the letter of their file.
        (
            "4k3/8/8/8/8/8/8/RR2K1RR w KQ - 0 1",
            "a1 h1",
            CastlingRules::Standard,
            "KQ",
        ),
        (
            "4k3/8/8/8/8/8/8/RR2K1RR w GB - 0 1",
            "b1 g1",
            CastlingRules::Chess960,
            "GB",
        ),
        (
            "4k3/8/8/8/8/8/8/RK5R w KQ - 0 1",
            "a1 h1",
            CastlingRules::Chess960,
            "KQ",
        ),
    ] {
        let position = position(fen);
        let names: Vec<_> = position
            .castling_rooks()
            .into_iter()
            .map(|square| square.to_string())
            .collect();
        assert_eq!(names.join(" "), rooks, "{fen}");
        assert_eq!(position.castling_rules(), rules, "{fen}");
        let text = position.written().to_string();
        assert_eq!(text.split(' ').nth(2), Some(letters), "{fen}");
    }
    let three = "4k3/8/8/8/8/8/8/RR2K1RR w KQB - 0 1".parse::<WrittenPosition>();
    assert_eq!(three, Err(UnreadablePosition));
}

#[test]
fn a_position_that_nobody_can_play_names_its_faults() {
    for (fen, expected) in [
        ("8/8/8/8/8/8/8/8 w - - 0 1", vec![Fault::Kings]),
        ("8/8/8/8/8/8/8/K7 w - - 0 1", vec![Fault::Kings]),
        ("KK6/8/8/8/8/8/8/7k w - - 0 1", vec![Fault::Kings]),
        (
            "P3k3/8/8/8/8/8/8/4K3 w - - 0 1",
            vec![Fault::PawnOnLastRank],
        ),
        (
            "4k3/8/8/8/8/8/8/p3K3 w - - 0 1",
            vec![Fault::PawnOnLastRank],
        ),
        ("Kk6/8/8/8/8/8/8/8 w - - 0 1", vec![Fault::OpponentInCheck]),
        ("K6R/7k/8/8/8/8/8/8 w - - 0 1", vec![Fault::OpponentInCheck]),
        (
            "P3k2R/8/8/8/8/8/8/4K3 w - - 0 1",
            vec![Fault::PawnOnLastRank, Fault::OpponentInCheck],
        ),
        // Nine queens are possible, but not with a pawn that is still there.
        ("4k3/8/8/8/QQQQQQQQ/Q7/8/4K3 b - - 0 1", vec![]),
        (
            "4k3/8/8/8/QQQQQQQQ/Q7/P7/4K3 b - - 0 1",
            vec![Fault::TooManyPieces],
        ),
        (
            "4k3/8/8/8/P7/8/PPPPPPPP/4K3 w - - 0 1",
            vec![Fault::TooManyPieces],
        ),
        // The two bishops of the start stand on squares of different colors.
        ("4k3/8/8/8/8/3BB3/PPPPPPPP/4K3 w - - 0 1", vec![]),
        (
            "4k3/8/8/8/8/2B1B3/PPPPPPPP/4K3 w - - 0 1",
            vec![Fault::TooManyPieces],
        ),
    ] {
        assert_eq!(faults(fen), expected, "{fen}");
    }
}

#[test]
fn a_check_must_come_from_a_last_move() {
    let impossible = vec![Fault::ImpossibleCheck];
    for (fen, expected) in [
        // A rook or a bishop appeared behind the piece that moved.
        ("4k3/8/8/8/1b6/8/4r3/4K3 w - - 0 1", vec![]),
        ("4k3/8/8/8/8/5n2/8/r3K3 w - - 0 1", vec![]),
        // Three checks at once, two from opposite sides, and two without an open line.
        ("4k3/8/8/8/8/5n2/4r3/r3K3 w - - 0 1", impossible.clone()),
        ("4k3/8/8/8/8/8/8/r3K2r w - - 0 1", impossible.clone()),
        ("k7/7b/8/8/4K3/8/8/1b6 w - - 0 1", impossible.clone()),
        ("4k3/8/8/8/8/3n1n2/8/4K3 w - - 0 1", impossible.clone()),
        ("4k3/8/8/8/8/8/3p1p2/4K3 w - - 0 1", impossible.clone()),
        // The pawn that just went to e4 gives check, or opened the diagonal through e2.
        ("8/8/8/5k2/3pP3/8/8/4K3 b - e3 0 1", vec![]),
        ("8/8/k7/8/3pP3/8/8/4KB2 b - e3 0 1", vec![]),
        ("8/8/8/8/3pP3/1k6/8/3BK3 b - e3 0 1", impossible.clone()),
        ("5k2/8/8/8/3pP3/8/8/4KR2 b - e3 0 1", impossible.clone()),
        ("5k2/8/8/8/3pP3/8/8/4KR2 b - - 0 1", vec![]),
    ] {
        assert_eq!(faults(fen), expected, "{fen}");
    }
}

#[test]
fn impossible_castling_rights_and_en_passant_squares_can_be_left_out() {
    let castling = Fault::CastlingRight;
    let en_passant = Fault::EnPassantSquare;
    for (fen, fault, corrected) in [
        // No rook, a king on another square, or no rights under the rules of ordinary chess.
        (
            "4k3/8/8/8/8/8/8/R3K2R w KQkq - 0 1",
            castling,
            "4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1",
        ),
        (
            "4k3/8/8/8/8/8/4K3/R6R w KQ - 0 1",
            castling,
            "4k3/8/8/8/8/8/4K3/R6R w - - 0 1",
        ),
        (
            "4k3/8/8/8/8/8/8/1R2K1R1 w KQ - 0 1",
            castling,
            "4k3/8/8/8/8/8/8/1R2K1R1 w - - 0 1",
        ),
        // The wrong side, no pawn, a piece on the way and the wrong rank.
        (
            "4k3/8/8/8/3pP3/8/8/4K3 w - e3 0 1",
            en_passant,
            "4k3/8/8/8/3pP3/8/8/4K3 w - - 0 1",
        ),
        (
            "4k3/8/8/8/3p4/8/8/4K3 b - e3 0 1",
            en_passant,
            "4k3/8/8/8/3p4/8/8/4K3 b - - 0 1",
        ),
        (
            "4k3/8/8/8/3pP3/8/4N3/4K3 b - e3 0 1",
            en_passant,
            "4k3/8/8/8/3pP3/8/4N3/4K3 b - - 0 1",
        ),
        (
            "2k5/8/8/2p5/8/8/8/4K3 w - c8 0 1",
            en_passant,
            "2k5/8/8/2p5/8/8/8/4K3 w - - 0 1",
        ),
    ] {
        let written = written(fen);
        let check = |forgiven: &[Fault]| written.check(CastlingRules::Standard, forgiven);
        assert_eq!(check(&[]).unwrap_err(), [fault], "{fen}");
        let position = check(&[castling, en_passant]).unwrap();
        assert_eq!(position.written().to_string(), corrected, "{fen}");
    }
    // The square stays in the position even where no pawn can capture.
    let quiet = "4k3/8/8/8/4P3/8/8/4K3 b - e3 0 1";
    assert_eq!(position(quiet).written().to_string(), quiet);
}

#[test]
fn a_forgiven_fault_leaves_the_position_as_it_is_written() {
    let rooks = written("4k3/8/8/8/8/8/PPPPPPPP/r2QKQ1r w - - 0 1");
    assert_eq!(
        rooks.check(CastlingRules::Standard, &[]).unwrap_err(),
        [Fault::TooManyPieces]
    );
    let rooks = written("4k3/8/8/8/8/8/PPPPPPPP/r3K2r w - - 0 1");
    let position = rooks.check(CastlingRules::Standard, &[Fault::ImpossibleCheck]);
    let position = position.unwrap();
    assert!(position.in_check());
    assert_eq!(position.written(), rooks);

    // Without two kings there is nothing to play, whatever is forgiven.
    let kings = written("8/8/8/8/8/8/8/K7 w - - 0 1");
    assert_eq!(
        kings
            .check(CastlingRules::Standard, &[Fault::Kings])
            .unwrap_err(),
        [Fault::Kings]
    );
}

#[test]
fn every_kind_of_piece_gives_check_along_its_own_way() {
    for (fen, in_check) in [
        ("4k3/8/8/8/8/8/4r3/4K3 w - - 0 1", true),
        ("4k3/4r3/8/8/8/8/4P3/4K3 w - - 0 1", false),
        ("4k3/8/8/8/8/8/8/r3K3 w - - 0 1", true),
        ("4k3/8/8/8/7b/8/8/4K3 w - - 0 1", true),
        ("4k3/8/8/8/7b/8/5P2/4K3 w - - 0 1", false),
        ("4k3/8/8/b7/8/8/8/4K3 w - - 0 1", true),
        ("4k3/8/8/8/4q3/8/8/4K3 w - - 0 1", true),
        ("4k3/8/8/8/8/8/6n1/4K3 w - - 0 1", true),
        ("4k3/8/8/8/8/8/3p4/4K3 w - - 0 1", true),
        ("4k3/8/8/8/8/8/4p3/4K3 w - - 0 1", false),
        ("4k3/3P4/8/8/8/8/8/4K3 b - - 0 1", true),
        ("4k3/8/3P4/8/8/8/8/4K3 b - - 0 1", false),
        ("8/7k/8/8/8/8/8/B5K1 b - - 0 1", false),
        ("7k/8/8/8/8/8/8/B5K1 b - - 0 1", true),
        ("k7/8/8/8/8/8/8/6KB b - - 0 1", true),
    ] {
        assert_eq!(position(fen).in_check(), in_check, "{fen}");
    }
}
