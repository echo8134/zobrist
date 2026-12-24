//! Talks to the Stockfish inside this test program, as the app does.

#![cfg(stockfish)]

use std::io::{self, BufRead as _, BufReader, ErrorKind, PipeReader, Write as _};
use std::thread::sleep;
use std::time::Duration;

use zobrist_stockfish::{Pipes, has_ended, start};

/// The first line that begins like this.
fn answer(answers: &mut BufReader<PipeReader>, beginning: &str) -> io::Result<String> {
    for line in answers.lines() {
        let line = line?;
        if line.starts_with(beginning) {
            return Ok(line);
        }
    }
    Err(ErrorKind::UnexpectedEof.into())
}

// One test, because one Stockfish runs in a program at a time.
#[test]
fn stockfish_answers_and_makes_room_for_the_next() -> io::Result<()> {
    let Pipes {
        mut commands,
        answers,
    } = start(Duration::ZERO)?;
    let mut answers = BufReader::new(answers);
    writeln!(commands, "uci")?;
    assert_eq!(answer(&mut answers, "id name")?, "id name Stockfish 19");
    answer(&mut answers, "uciok")?;
    writeln!(commands, "position fen 6k1/5ppp/8/8/8/8/8/R6K w - - 0 1")?;
    writeln!(commands, "go depth 5")?;
    assert_eq!(answer(&mut answers, "bestmove")?, "bestmove a1a8");

    // A search without an end holds the place until it is told to stop.
    writeln!(commands, "position startpos")?;
    writeln!(commands, "go infinite")?;
    answer(&mut answers, "info depth 5")?;
    let refused = start(Duration::from_millis(50)).map(drop);
    assert_eq!(
        refused.map_err(|error| error.kind()),
        Err(ErrorKind::ResourceBusy)
    );
    writeln!(commands, "quit")?;

    // The app can also just let go of the pipes.
    let second = start(Duration::from_secs(5))?;
    drop(second);
    let Pipes {
        mut commands,
        answers,
    } = start(Duration::from_secs(5))?;
    writeln!(commands, "isready")?;
    answer(&mut BufReader::new(answers), "readyok")?;
    writeln!(commands, "quit")?;
    while !has_ended() {
        sleep(Duration::from_millis(5));
    }
    Ok(())
}
