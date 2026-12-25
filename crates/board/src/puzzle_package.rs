//! A package of ready-made puzzles, read and judged the same way on every device.
//!
//! A package is PGN in Zstandard frames. Each frame can be read alone. The puzzles are in the order
//! of their ratings, and the opponent plays the first move of each.

use std::ops::Range;

use ruzstd::decoding::{BlockDecodingStrategy, FrameDecoder};
use serde::Serialize;
use zobrist_core::game::Game;
use zobrist_core::pgn;
use zobrist_core::puzzle::{FirstMove, Puzzle};
use zobrist_core::recall::Standing;

use crate::puzzle::{PackagePuzzle, PackageQuestion, PuzzleAnswer, PuzzleResult, PuzzleStart};
use crate::training::{LichessPuzzle, PuzzleTry};

const DAMAGED: &str = "This package of puzzles is damaged.";
/// Every puzzle begins with this line.
const FIRST_LINE: &str = "[Event \"";
const RATING_LINE: &str = "[PuzzleRating \"";
/// The name of a puzzle stands behind this address.
const ADDRESS: &str = "https://lichess.org/training/";
/// The player can start at each multiple of this rating.
const RATING_STEP: u16 = 50;
/// One answer ends after this many puzzles.
const PUZZLES: usize = 50;

/// One downloaded package.
pub struct PackageReader {
    bytes: Vec<u8>,
    frames: Vec<Frame>,
    starts: Vec<PuzzleStart>,
    opened: Option<Opened>,
}

struct Frame {
    /// Where it begins in the package.
    offset: usize,
    /// The number of its first puzzle, from 1.
    first: u32,
    puzzles: u32,
}

/// The frame that was read last.
struct Opened {
    frame: usize,
    text: String,
    puzzles: Vec<Range<usize>>,
}

/// The next puzzles of a package.
#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct PackagePuzzles {
    /// In the order of their ratings. They do not tell the solutions.
    pub puzzles: Vec<PackagePuzzle>,
    /// The puzzles left out because the player knows them for now.
    pub known: u32,
    /// When the first of those comes back, in seconds since 1970.
    pub due: Option<u64>,
    /// The puzzle to continue from, unless this was the last one.
    pub next: Option<u32>,
}

impl PackageReader {
    /// Reads a package once to its end, so a damaged one is refused before a puzzle shows.
    pub fn new(bytes: Vec<u8>) -> Result<Self, String> {
        let mut frames = Vec::new();
        let mut starts: Vec<PuzzleStart> = Vec::new();
        let mut offset = 0;
        let mut first = 1;
        while offset < bytes.len() {
            let (text, length) = read_frame(&bytes[offset..])?;
            let mut puzzles = 0;
            for line in text.lines() {
                if line.starts_with(FIRST_LINE) {
                    puzzles += 1;
                } else if let Some(rating) = line.strip_prefix(RATING_LINE) {
                    let rating = rating.trim_end_matches("\"]");
                    let rating = rating.parse().map_err(|_| DAMAGED)?;
                    mark_starts(&mut starts, rating, first + puzzles - 1);
                }
            }
            frames.push(Frame {
                offset,
                first,
                puzzles,
            });
            first += puzzles;
            offset += length;
        }
        if starts.is_empty() {
            return Err(DAMAGED.to_owned());
        }
        Ok(Self {
            bytes,
            frames,
            starts,
            opened: None,
        })
    }

    /// Where the player can start, from the lowest rating up.
    #[must_use]
    pub fn starts(&self) -> &[PuzzleStart] {
        &self.starts
    }

    /// The next puzzles from this number on. `standing` tells what the tries at a puzzle came to.
    /// `now` is in seconds since 1970.
    pub fn list(
        &mut self,
        from: u32,
        all: bool,
        now: u64,
        standing: impl Fn(&str, &LichessPuzzle) -> Option<Standing>,
    ) -> Result<PackagePuzzles, String> {
        let mut listed = PackagePuzzles {
            puzzles: Vec::new(),
            known: 0,
            due: None,
            next: None,
        };
        let Some(frame) = self.frame_with(from) else {
            // The page asks behind the last puzzle whether there are more by now.
            return Ok(listed);
        };
        let end = frame.first + frame.puzzles;
        let last = self.frames.last().is_some_and(|last| last.first < end);
        let mut number = from;
        while number < end && listed.puzzles.len() < PUZZLES {
            let game = self.game(number)?;
            let puzzle = Puzzle::of(&game, FirstMove::Opponent).ok_or(DAMAGED)?;
            let lichess = lichess(&game)?;
            let standing = standing(&puzzle.key(), &lichess);
            let back = standing
                .and_then(|standing| standing.known_until)
                .filter(|back| !all && *back > now);
            if let Some(back) = back {
                listed.known += 1;
                listed.due = Some(listed.due.map_or(back, |due| due.min(back)));
            } else {
                listed.puzzles.push(PackagePuzzle {
                    number,
                    rating: lichess.rating,
                    position: puzzle.position().into(),
                    last: standing.map(|standing| PuzzleResult::of(standing.solved)),
                });
            }
            number += 1;
        }
        listed.next = (number < end || !last).then_some(number);
        Ok(listed)
    }

    /// Judges a move, and gives the try to save if the move decided the first one. `now` is in
    /// seconds since 1970.
    pub fn answer(
        &mut self,
        question: PackageQuestion,
        now: u64,
    ) -> Result<(PuzzleAnswer, Option<PuzzleTry>), String> {
        let game = self.game(question.number)?;
        let puzzle = Puzzle::of(&game, FirstMove::Opponent).ok_or(DAMAGED)?;
        let found: Vec<_> = question.found.into_iter().map(Into::into).collect();
        let played = question.played.map(Into::into);
        let judgement = puzzle.judge(&found, played.as_ref());
        let answer = PuzzleAnswer::from(judgement.ok_or("This move does not fit the puzzle.")?);
        let first_try = match answer.result(played.is_none()) {
            Some(solved) if !question.missed => {
                let lichess = Some(lichess(&game)?);
                Some(PuzzleTry::new(puzzle.key(), now, solved, lichess))
            }
            _ => None,
        };
        Ok((answer, first_try))
    }

    /// The PGN of a puzzle.
    pub fn pgn(&mut self, number: u32) -> Result<&str, String> {
        self.text(number)
    }

    fn frame_with(&self, number: u32) -> Option<&Frame> {
        self.frames
            .iter()
            .find(|frame| (frame.first..frame.first + frame.puzzles).contains(&number))
    }

    fn game(&mut self, number: u32) -> Result<Game, String> {
        let text = self.text(number)?;
        pgn::read_single_game(text.as_bytes()).ok_or_else(|| DAMAGED.to_owned())
    }

    fn text(&mut self, number: u32) -> Result<&str, String> {
        let frame = self.frame_with(number).ok_or(DAMAGED)?;
        let (offset, first) = (frame.offset, frame.first);
        let opened = match self.opened.take() {
            Some(opened) if opened.frame == offset => opened,
            _ => Opened::read(offset, read_frame(&self.bytes[offset..])?.0),
        };
        let opened = self.opened.insert(opened);
        usize::try_from(number - first)
            .ok()
            .and_then(|index| opened.puzzles.get(index))
            .and_then(|range| opened.text.get(range.clone()))
            .ok_or_else(|| DAMAGED.to_owned())
    }
}

impl Opened {
    fn read(frame: usize, text: String) -> Self {
        let mut begins = vec![0];
        begins.extend(
            text.match_indices("\n[Event \"")
                .map(|(line_end, _)| line_end + 1),
        );
        let ends = begins.iter().skip(1).copied().chain([text.len()]);
        let puzzles = begins.iter().zip(ends).map(|(begin, end)| *begin..end);
        Self {
            frame,
            puzzles: puzzles.collect(),
            text,
        }
    }
}

/// Reads the first frame and tells how many bytes it takes.
fn read_frame(bytes: &[u8]) -> Result<(String, usize), String> {
    let mut rest = bytes;
    let mut decoder = FrameDecoder::new();
    decoder.reset(&mut rest).map_err(|_| DAMAGED)?;
    decoder
        .decode_blocks(&mut rest, BlockDecodingStrategy::All)
        .map_err(|_| DAMAGED)?;
    let text = decoder.collect().ok_or(DAMAGED)?;
    let text = String::from_utf8(text).map_err(|_| DAMAGED)?;
    Ok((text, bytes.len() - rest.len()))
}

/// Notes the lowest puzzle, and the first one at each round rating above it.
fn mark_starts(starts: &mut Vec<PuzzleStart>, rating: u16, number: u32) {
    let Some(last) = starts.last() else {
        starts.push(PuzzleStart { rating, number });
        return;
    };
    let round = rating - rating % RATING_STEP;
    if round > last.rating {
        starts.push(PuzzleStart {
            rating: round,
            number,
        });
    }
}

fn lichess(game: &Game) -> Result<LichessPuzzle, String> {
    let number = |name| game.tag(name)?.parse().ok();
    let puzzle = || {
        Some(LichessPuzzle {
            id: game.tag("Site")?.strip_prefix(ADDRESS)?.to_owned(),
            rating: number("PuzzleRating")?,
            deviation: number("PuzzleDeviation")?,
        })
    };
    puzzle().ok_or_else(|| DAMAGED.to_owned())
}
