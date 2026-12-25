//! The position command that an engine gets.

use zobrist_core::game::Move;
use zobrist_core::rules::{CastlingRules, Coordinates, WrittenPosition};
use zobrist_engine::Position;

#[test]
fn a_position_command_limits_counters_that_end_stockfish() {
    for (counters, told) in [
        ("149 4999", "149 4999"),
        ("4294967295 4294967295", "150 5000"),
    ] {
        let start = format!("4k3/8/8/8/8/8/4P3/4K3 w - - {counters}")
            .parse::<WrittenPosition>()
            .unwrap()
            .check(CastlingRules::Standard, &[])
            .unwrap();
        let first = start.legal_moves()[0];
        let mut position = start.clone();
        position.play(first);
        let (threat, _) = Position::threat(&start).unwrap();
        let commands = [
            Position::after(&start, &[], &start).command,
            Position::after(&start, &[Move::Legal(first)], &position).command,
            threat.command,
        ];
        let fen = |turn| format!("position fen 4k3/8/8/8/8/8/4P3/4K3 {turn} - - {told}");
        assert_eq!(
            commands,
            [
                fen("w"),
                format!(
                    "{} moves {}",
                    fen("w"),
                    Coordinates::of(first, CastlingRules::Standard)
                ),
                fen("b"),
            ]
        );
    }
}
