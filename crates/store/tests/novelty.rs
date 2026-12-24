//! The first new move of a game, compared with the games played before it.

use std::sync::atomic::AtomicBool;
use std::{env, error, fs, process};

use zobrist_core::game::Game;
use zobrist_core::pgn::{self, Entry};
use zobrist_store::{Database, DatabaseWriter, Novelty};

type Outcome<T = ()> = Result<T, Box<dyn error::Error>>;

fn game(white: &str, date: &str, moves: &str) -> Outcome<Game> {
    let text = format!("[White \"{white}\"]\n[Date \"{date}\"]\n\n{moves} *\n");
    let mut games = Vec::new();
    pgn::read_games(text.as_bytes(), |entry| {
        if let Entry::Game { game, .. } = entry {
            games.push(*game);
        }
    })?;
    Ok(games.pop().ok_or("no game")?)
}

/// Compares games of a date and moves with earlier ones, which have a White player too.
fn compare(
    test: &str,
    reference: &[(&str, &str, &str)],
    games: &[(&str, &str)],
) -> Outcome<Vec<Novelty>> {
    let path = env::temp_dir().join(format!("zobrist-novelty-{test}-{}.zobrist", process::id()));
    let mut writer = DatabaseWriter::create(&path)?;
    for (white, date, moves) in reference {
        writer.push(&game(white, date, moves)?)?;
    }
    writer.finish()?;
    let games: Vec<_> = games
        .iter()
        .map(|(date, moves)| game("Ada", date, moves))
        .collect::<Outcome<_>>()?;
    let novelties = Database::open(&path)?.novelties(&games, &AtomicBool::new(false));
    fs::remove_file(&path)?;
    Ok(novelties?.ok_or("stopped")?)
}

/// The new move with its place, the number of earlier games and White of the latest one.
fn found(novelties: &[Novelty]) -> Vec<(usize, &str, usize, &str)> {
    novelties
        .iter()
        .filter_map(|novelty| match novelty {
            Novelty::Move {
                ply,
                notation,
                earlier,
                latest,
            } => Some((*ply, notation.as_str(), *earlier, latest.white.as_str())),
            Novelty::Known | Novelty::NoEarlierGame | Novelty::Undated => None,
        })
        .collect()
}

#[test]
fn names_the_new_move_and_the_latest_of_the_earlier_games() -> Outcome {
    let reference = [
        ("Cora", "1990.01.01", "1. e4 e5 2. Nf3 Nc6 3. Bb5 a6"),
        ("Dan", "1995.06.02", "1. e4 e5 2. Nf3 Nc6 3. Bc4"),
        ("Eve", "1992.03.04", "1. e4 e5 2. Nf3 Nc6"),
        ("Finn", "1999.01.01", "1. d4 d5"),
    ];
    let novelties = compare(
        "new-move",
        &reference,
        &[
            ("2000.01.01", "1. e4 e5 2. Nf3 Nc6 3. d4 exd4"),
            ("2000.01.01", "1. e4 e5 2. Nf3 Nc6 3. Bb5 Nf6"),
            ("1994.01.01", "1. e4 e5 2. Nf3 Nc6 3. Bc4"),
        ],
    )?;
    assert_eq!(
        found(&novelties),
        [
            (4, "3. d4", 3, "Dan"),
            (5, "3... Nf6", 1, "Cora"),
            (4, "3. Bc4", 2, "Eve"),
        ]
    );
    Ok(())
}

#[test]
fn another_order_of_moves_and_a_repetition_are_not_new() -> Outcome {
    let reference = [(
        "Cora",
        "1990.01.01",
        "1. Nf3 Nf6 2. Ng1 Ng8 3. d4 d5 4. c4 e6",
    )];
    let novelties = compare(
        "order",
        &reference,
        &[("2000.01.01", "1. c4 e6 2. d4 d5 3. Nc3")],
    )?;
    assert_eq!(found(&novelties), [(4, "3. Nc3", 1, "Cora")]);
    // The start position occurs twice in the earlier game, which still counts once.
    let novelties = compare("order", &reference, &[("2000.01.01", "1. a3")])?;
    assert_eq!(found(&novelties), [(0, "1. a3", 1, "Cora")]);
    Ok(())
}

#[test]
fn only_games_that_were_certainly_earlier_count() -> Outcome {
    let reference = [
        ("Same day", "2000.05.10", "1. e4 e5"),
        ("Later", "2001.01.01", "1. e4 e5"),
        ("No year", "????.??.??", "1. e4 e5"),
        ("That year", "2000.??.??", "1. e4 e5"),
        ("That month", "2000.05.??", "1. e4 e5"),
        ("Month before", "2000.04.??", "1. e4 c5"),
    ];
    let novelties = compare(
        "dates",
        &reference,
        &[
            ("2000.05.10", "1. e4 e5"),
            // The whole year 2000 is before 2001, but nothing is certainly before 2000 here.
            ("2001.??.??", "1. e4 e6"),
            ("2000.??.??", "1. e4 e5"),
        ],
    )?;
    assert_eq!(
        found(&novelties),
        [
            (1, "1... e5", 1, "Month before"),
            (1, "1... e6", 4, "That year"),
        ]
    );
    assert_eq!(novelties[2], Novelty::NoEarlierGame);
    Ok(())
}

#[test]
fn says_why_a_game_has_no_new_move() -> Outcome {
    let reference = [("Cora", "1990.01.01", "1. e4 e5 2. Nf3")];
    assert_eq!(
        compare(
            "reasons",
            &reference,
            &[
                ("2000.01.01", "1. e4 e5"),
                ("1980.01.01", "1. e4 e5"),
                ("????.??.??", "1. d4"),
            ]
        )?,
        [Novelty::Known, Novelty::NoEarlierGame, Novelty::Undated]
    );
    Ok(())
}

#[test]
fn a_stop_leaves_no_answer() -> Outcome {
    let path = env::temp_dir().join(format!("zobrist-novelty-stop-{}.zobrist", process::id()));
    let mut writer = DatabaseWriter::create(&path)?;
    writer.push(&game("Cora", "1990.01.01", "1. e4")?)?;
    writer.finish()?;
    let stop = AtomicBool::new(true);
    let games = [game("Ada", "2000.01.01", "1. d4")?];
    let novelties = Database::open(&path)?.novelties(&games, &stop);
    fs::remove_file(&path)?;
    assert_eq!(novelties?, None);
    Ok(())
}
