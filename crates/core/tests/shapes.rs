//! Reading and writing board annotations in a PGN comment.

#![expect(
    clippy::unwrap_used,
    reason = "a helper that cannot read its square fails the test"
)]

use zobrist_core::rules::Square;
use zobrist_core::shapes::Color::{self, Blue, Green, Red, Yellow};
use zobrist_core::shapes::{Arrow, ColoredSquare, Shapes, join, split};

fn at(name: &str) -> Square {
    name.parse().unwrap()
}

fn square(color: Color, square: Square) -> ColoredSquare {
    ColoredSquare { color, square }
}

#[test]
fn splits_commands_in_comment_order() {
    for (comment, text, squares, arrows) in [
        (
            "A good square [%csl Gd4] [%cal Ge2e4,Rd1d8]",
            "A good square",
            vec![square(Green, at("d4"))],
            vec![
                Arrow::new(Green, at("e2"), at("e4")).unwrap(),
                Arrow::new(Red, at("d1"), at("d8")).unwrap(),
            ],
        ),
        (
            "[%cal Yb1c3]",
            "",
            vec![],
            vec![Arrow::new(Yellow, at("b1"), at("c3")).unwrap()],
        ),
        (
            "[%csl Ra3,Bb4][%cal Gc2c4] Plan",
            "Plan",
            vec![square(Red, at("a3")), square(Blue, at("b4"))],
            vec![Arrow::new(Green, at("c2"), at("c4")).unwrap()],
        ),
        (
            "Before [%csl Gd4] after",
            "Before after",
            vec![square(Green, at("d4"))],
            vec![],
        ),
        ("No shapes here", "No shapes here", vec![], vec![]),
        (
            "[%clk 1:00:00] [%csl Gd4]",
            "[%clk 1:00:00]",
            vec![square(Green, at("d4"))],
            vec![],
        ),
        (
            "[%csl Gd4] [%csl Re5]",
            "",
            vec![square(Green, at("d4")), square(Red, at("e5"))],
            vec![],
        ),
        (
            "[%csl Gd4,Gd4] [%cal Ge2e4,Ge2e4]",
            "",
            vec![square(Green, at("d4"))],
            vec![Arrow::new(Green, at("e2"), at("e4")).unwrap()],
        ),
    ] {
        let (actual_text, shapes) = split(comment);
        assert_eq!(actual_text, text, "{comment}");
        assert_eq!(shapes.squares(), squares, "{comment}");
        assert_eq!(shapes.arrows(), arrows, "{comment}");
    }
}

#[test]
fn keeps_each_malformed_command_as_text() {
    for comment in [
        "[%csl Xd4]",
        "[%csl Gd9]",
        "[%cal Ge2]",
        "[%cal Ge2e2]",
        "[%csl Gd4,]",
        "[%csl]",
        "[%csl Gd4",
        "[%cal Ge2e4,Rd1d1]",
    ] {
        assert_eq!(split(comment), (comment.to_owned(), Shapes::default()));
    }
}

#[test]
fn preserves_text_spacing_away_from_shapes() {
    let (text, shapes) = split("  A  plan\t[%cal Ge2e4] \n [%csl Bb4]\tfor  later.  ");
    assert_eq!(text, "A  plan for  later.");
    assert_eq!(shapes.squares(), [square(Blue, at("b4"))]);
    assert_eq!(
        shapes.arrows(),
        [Arrow::new(Green, at("e2"), at("e4")).unwrap()]
    );
}

#[test]
fn joins_the_parts_then_splits_them_back() {
    for (text, squares, arrows, comment) in [
        (
            "A good square",
            vec![square(Green, at("d4"))],
            vec![
                Arrow::new(Green, at("e2"), at("e4")).unwrap(),
                Arrow::new(Red, at("d1"), at("d8")).unwrap(),
            ],
            "A good square [%csl Gd4] [%cal Ge2e4,Rd1d8]",
        ),
        (
            "",
            vec![],
            vec![Arrow::new(Yellow, at("b1"), at("c3")).unwrap()],
            "[%cal Yb1c3]",
        ),
        (
            "Plan",
            vec![square(Red, at("a3")), square(Blue, at("b4"))],
            vec![],
            "Plan [%csl Ra3,Bb4]",
        ),
        ("Plan", vec![], vec![], "Plan"),
        ("", vec![], vec![], ""),
    ] {
        let mut shapes = Shapes::default();
        for square in squares {
            shapes.add_square(square);
        }
        for arrow in arrows {
            shapes.add_arrow(arrow);
        }
        let joined = join(text, &shapes);
        assert_eq!(joined, comment);
        assert_eq!(split(&joined), (text.to_owned(), shapes));
    }
}

#[test]
fn constructing_shapes_keeps_only_the_first_copy_of_each() {
    assert_eq!(Arrow::new(Red, at("e2"), at("e2")), None);
    let mut shapes = Shapes::default();
    for color in [Green, Red, Green] {
        shapes.add_square(square(color, at("d4")));
        shapes.add_arrow(Arrow::new(color, at("e2"), at("e4")).unwrap());
    }
    assert_eq!(
        shapes.squares(),
        [square(Green, at("d4")), square(Red, at("d4"))]
    );
    assert_eq!(
        shapes.arrows(),
        [
            Arrow::new(Green, at("e2"), at("e4")).unwrap(),
            Arrow::new(Red, at("e2"), at("e4")).unwrap()
        ]
    );
}
