//! Reads any bytes as PGN. Whatever the reader makes of them, it must give the places of the
//! games in order, must not depend on how the bytes arrive, and must read back what it writes.
#![no_main]

use std::hint::black_box;
use std::io::{self, Read};

use libfuzzer_sys::fuzz_target;
use zobrist_core::comment::MoveReadings;
use zobrist_core::game::Game;
use zobrist_core::pgn::{self, Entry, Reason};
use zobrist_core::shapes;
use zobrist_fuzz::within_memory;

/// Hands out at most this many bytes at a time, like a pipe or a decompressor.
struct Pieces<'a>(&'a [u8], usize);

impl Read for Pieces<'_> {
    fn read(&mut self, output: &mut [u8]) -> io::Result<usize> {
        let count = self.1.min(output.len());
        self.0.read(&mut output[..count])
    }
}

fn read(source: &[u8], piece: usize) -> Vec<Entry> {
    let mut entries = Vec::new();
    pgn::read_games(Pieces(source, piece), |entry| entries.push(entry))
        .expect("damage in the text never ends the reading");
    entries
}

fn check_places(entries: &[Entry], length: usize) {
    let mut games = 0;
    let mut last = 0;
    for entry in entries {
        let range = match entry {
            Entry::Game { problem, range, .. } => {
                games += 1;
                if let Some(problem) = problem {
                    assert_eq!(problem.game_number, games);
                }
                range.as_ref()
            }
            Entry::StrayText { after_game, range } => {
                assert_eq!(*after_game, games);
                Some(range)
            }
        };
        if let Some(range) = range {
            assert!(last <= range.start && range.start <= range.end);
            last = range.end;
        }
    }
    assert!(last <= length as u64);
}

/// A line break at the end says nothing new, except behind a tag line that the source breaks off.
fn check_line_break(source: &[u8], entries: &[Entry]) {
    if let Some(Entry::Game {
        problem: Some(problem),
        ..
    }) = entries.last()
        && problem.reason == Reason::UnreadableTagLine
    {
        return;
    }
    assert_eq!(read(&[source, b"\n"].concat(), usize::MAX), entries);
}

fn check_written(game: &Game) {
    let mut text = Vec::new();
    if pgn::write_game(game, &mut text).is_err() {
        return;
    }
    let again = read(&text, usize::MAX);
    let [
        Entry::Game {
            game: read,
            problem,
            ..
        },
    ] = again.as_slice()
    else {
        panic!("one written game reads as {again:?}");
    };
    assert_eq!(**read, *game);
    // The writer keeps a start position that it cannot read, as long as no move depends on it.
    let reason = problem.as_ref().map(|problem| &problem.reason);
    assert!(
        matches!(reason, None | Some(Reason::InvalidFen)),
        "{reason:?}"
    );
}

fn read_comments(game: &Game) {
    let mut pending = vec![game.steps()];
    while let Some(line) = pending.pop() {
        for step in line {
            pending.extend(step.variations());
            for comment in step.node().comments_after() {
                black_box(MoveReadings::default().read_comment(comment));
                let (text, drawn) = shapes::split(comment);
                black_box(shapes::join(&text, &drawn));
            }
        }
    }
}

fuzz_target!(|source: &[u8]| {
    let entries = within_memory(source.len(), 4 << 20, 4096, || read(source, usize::MAX));
    check_places(&entries, source.len());
    assert_eq!(read(source, 1 + source.len() % 7), entries);
    check_line_break(source, &entries);
    for entry in &entries {
        if let Entry::Game { game, .. } = entry {
            check_written(game);
            read_comments(game);
        }
    }
    black_box(pgn::is_single_game(source));
    black_box(pgn::read_export_record(source, |_| ()).is_ok());
});
