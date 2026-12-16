//! Check the selected moves together, counting games even after a repetition.

use std::collections::HashMap;

use shakmaty::{Chess, Move};

use crate::{Database, OpenError};

/// Evidence for one move from its exact parent position in a single reference.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ReferenceCount {
    /// Games that reach the parent, including games ending there.
    pub reached: usize,
    /// Games with at least one legal continuation from the parent.
    pub continued: usize,
    /// Games playing the requested move at any occurrence of the parent.
    pub played: usize,
}

#[derive(Default)]
struct GameCount {
    last: u64,
    total: usize,
}

impl GameCount {
    fn include(&mut self, number: u64) {
        if self.last != number {
            self.last = number;
            self.total += 1;
        }
    }
}

#[derive(Default)]
struct Parent {
    reached: GameCount,
    continued: GameCount,
    moves: HashMap<Move, GameCount>,
}

impl Database {
    /// Counts games for each (parent, move) pair in input order in one main-line scan.
    /// A later occurrence can disprove a novelty even if a game first chose another move.
    pub fn reference_counts(
        &self,
        line: &[(Chess, Move)],
    ) -> Result<Vec<ReferenceCount>, OpenError> {
        let mut parents = HashMap::<&Chess, Parent>::new();
        for (position, played) in line {
            parents
                .entry(position)
                .or_default()
                .moves
                .entry(*played)
                .or_default();
        }
        let mut decoder = self.decoder()?;
        for number in 1..=self.game_count() {
            decoder.inspect_main_line(|position, next| {
                if let Some(parent) = parents.get_mut(position) {
                    parent.reached.include(number);
                    if let Some(next) = next {
                        parent.continued.include(number);
                        if let Some(played) = parent.moves.get_mut(&next) {
                            played.include(number);
                        }
                    }
                }
            })?;
        }
        decoder.check_main_lines_end()?;
        Ok(line
            .iter()
            .map(|(position, played)| {
                let parent = &parents[position];
                ReferenceCount {
                    reached: parent.reached.total,
                    continued: parent.continued.total,
                    played: parent.moves[played].total,
                }
            })
            .collect())
    }
}
