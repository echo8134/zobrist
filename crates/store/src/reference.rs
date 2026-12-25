//! Check the selected moves together, counting games even after a repetition.

use std::collections::HashMap;

use zobrist_core::game;
use zobrist_core::rules::{ChessMove, ChessPosition};

use crate::index_file::{Covered, Games, IndexPiece};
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
    moves: HashMap<ChessMove, GameCount>,
}

fn parents(line: &[(ChessPosition, ChessMove)]) -> HashMap<&ChessPosition, Parent> {
    let mut parents = HashMap::<_, Parent>::new();
    for (position, played) in line {
        let parent = parents.entry(position).or_default();
        parent.moves.entry(*played).or_default();
    }
    parents
}

impl Database {
    /// Counts games for each (parent, move) pair in input order.
    /// A later occurrence can disprove a novelty even if a game first chose another move.
    pub fn reference_counts(
        &self,
        line: &[(ChessPosition, ChessMove)],
    ) -> Result<Vec<ReferenceCount>, OpenError> {
        let listed = self.index.as_ref().and_then(|index| {
            let mut parents = parents(line);
            for (position, parent) in &mut parents {
                for piece in &index.pieces {
                    self.count_listed(piece, position, parent).ok()?;
                }
            }
            Some((parents, index.covered))
        });
        let (mut parents, covered) = listed.unwrap_or_else(|| (parents(line), Covered::default()));
        let mut decoder = self.decoder_after(covered)?;
        for number in covered.games + 1..=self.game_count() {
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

    /// Counts the games of one index for a position.
    fn count_listed(
        &self,
        index: &IndexPiece,
        position: &ChessPosition,
        parent: &mut Parent,
    ) -> Result<(), OpenError> {
        let mut replayed = Vec::new();
        let common = match index.find(position)? {
            Games::Candidates(games) => {
                replayed = games;
                false
            }
            Games::Common(list) => {
                // The list tells the move after the first occurrence only. A game that plays
                // one of these moves after a later one has the position after that move too.
                let next = list.played(position)?;
                let next: Vec<_> = next.into_iter().map(|next| Some(next?.0)).collect();
                parent.reached.total += list.count;
                for (next, [games, ..]) in next.iter().zip(&list.counts) {
                    if let Some(game::Move::Legal(played)) = next {
                        parent.continued.total += games;
                        if let Some(count) = parent.moves.get_mut(played) {
                            count.total += games;
                        }
                    }
                }
                for played in parent.moves.keys() {
                    let mut child = position.clone();
                    child.play(*played);
                    let mut children = index.games_with(&child)?.into_iter().peekable();
                    let played = Some(game::Move::Legal(*played));
                    index.visit_all(&list, |game| {
                        while children.next_if(|number| *number < game.number).is_some() {}
                        let later = children.next_if_eq(&game.number).is_some();
                        let next = next[game.next];
                        if later && next != played || next == Some(game::Move::Null) {
                            replayed.push(game.number);
                        }
                    })?;
                }
                replayed.sort_unstable();
                replayed.dedup();
                true
            }
        };
        let replayed: Vec<_> = replayed.into_iter().map(|number| number + 1).collect();
        let found = self.read_shares(&replayed, |games, number| {
            let mut nexts = Vec::new();
            games.at(number - 1)?.inspect_main_line(|reached, next| {
                if reached == position {
                    nexts.push(next);
                }
            })?;
            Ok((!nexts.is_empty()).then_some(nexts))
        })?;
        for nexts in found {
            // What the list counted already.
            let known = common.then_some(nexts[0]);
            let continued = nexts.iter().any(Option::is_some);
            parent.reached.total += usize::from(known.is_none());
            parent.continued.total +=
                usize::from(continued && known.is_none_or(|first| first.is_none()));
            for (played, count) in &mut parent.moves {
                let later = nexts.contains(&Some(*played)) && known != Some(Some(*played));
                count.total += usize::from(later);
            }
        }
        Ok(())
    }
}
