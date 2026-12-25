//! The packages of ready-made puzzles. The page downloads and keeps them.

use std::collections::BTreeMap;

use serde::Serialize;
use wasm_bindgen::prelude::wasm_bindgen;
use zobrist_board::{LichessPuzzle, PackageReader, PuzzleTry, TrainingEntry};
use zobrist_core::recall::{Standing, Try};

/// One downloaded package.
#[wasm_bindgen]
pub struct BrowserPuzzles(PackageReader);

/// The tries of the player at all puzzles, from this browser and from the account.
#[wasm_bindgen]
#[derive(Default)]
pub struct BrowserResults {
    by_position: BTreeMap<String, Vec<(String, PuzzleTry)>>,
}

/// The answer to a move, and the entry for the account if it decided the first try.
#[wasm_bindgen(getter_with_clone)]
pub struct Judged {
    /// The JSON of `PuzzleAnswer`.
    pub answer: String,
    /// The JSON of the result.
    pub entry: Option<String>,
}

#[wasm_bindgen]
impl BrowserResults {
    /// No tries yet.
    #[must_use]
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        Self::default()
    }

    /// Adds an entry of the account. One that this version does not know is passed over.
    pub fn add(&mut self, id: String, body: &str) {
        if let Ok(TrainingEntry::Puzzle(one)) = serde_json::from_str(body) {
            let tries = self.by_position.entry(one.position.clone()).or_default();
            tries.push((id, one));
        }
    }

    fn standing(&self, position: &str, lichess: &str) -> Option<Standing> {
        let tries = self.by_position.get(position)?.iter();
        Standing::after(
            tries
                .filter(|(_, one)| one.counts_for(position, lichess))
                .map(|(id, one)| Try {
                    id,
                    at: one.at,
                    solved: one.solved,
                }),
        )
    }
}

#[wasm_bindgen]
impl BrowserPuzzles {
    /// Reads a package once to its end, so a damaged one is refused before a puzzle shows.
    #[wasm_bindgen(constructor)]
    pub fn new(bytes: Vec<u8>) -> Result<Self, String> {
        PackageReader::new(bytes).map(Self)
    }

    /// Where the player can start, as the JSON of a list of `PuzzleStart`.
    pub fn starts(&self) -> Result<String, String> {
        json(&self.0.starts())
    }

    /// The next puzzles from this number on, as the JSON of `ListPackagePuzzles` without its type.
    /// `now` is in seconds since 1970.
    pub fn list(
        &mut self,
        results: &BrowserResults,
        from: u32,
        all: bool,
        now: u32,
    ) -> Result<String, String> {
        let standing =
            |position: &str, lichess: &LichessPuzzle| results.standing(position, &lichess.id);
        json(&self.0.list(from, all, now.into(), standing)?)
    }

    /// Judges the move in the JSON of a `PackageQuestion`. `now` is in seconds since 1970.
    pub fn answer(&mut self, question: &str, now: u32) -> Result<Judged, String> {
        let question = serde_json::from_str(question).map_err(|error| error.to_string())?;
        let (answer, first_try) = self.0.answer(question, now.into())?;
        let entry = first_try.map(|one| json(&TrainingEntry::Puzzle(one)));
        Ok(Judged {
            answer: json(&answer)?,
            entry: entry.transpose()?,
        })
    }

    /// The PGN of a puzzle.
    pub fn pgn(&mut self, number: u32) -> Result<String, String> {
        Ok(self.0.pgn(number)?.to_owned())
    }
}

fn json(value: &impl Serialize) -> Result<String, String> {
    serde_json::to_string(value).map_err(|error| error.to_string())
}
