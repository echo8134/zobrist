//! Finds games by what an annotator added to their moves.

use std::sync::{Arc, PoisonError};

use zobrist_core::comment::MoveReadings;
use zobrist_core::game::AnnotationSymbol;
use zobrist_core::shapes::{self, Shapes};

use crate::codec::Annotation;
use crate::{Database, OpenError, PgnGameRow, SearchText};

/// Something that an annotator can add to a game.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum AnnotationKind {
    /// A comment with text. Recorded times, evaluations, arrows and coloured squares are not text.
    Comment,
    /// A variation.
    Variation,
    /// An arrow or a coloured square.
    Shape,
    /// A move marked as a novelty.
    Novelty,
}

/// What a game must have somewhere in its main line or variations. An empty query asks for
/// nothing.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct AnnotationQuery {
    /// Part of the text of one comment, matched as a [`SearchText`].
    pub text: String,
    /// All of these.
    pub kinds: Vec<AnnotationKind>,
    /// Any of these symbols. An empty list asks for none.
    pub symbols: Vec<AnnotationSymbol>,
}

/// Some games of a collection.
#[derive(Clone, Debug, Default)]
pub struct GameSet(Vec<u64>);

impl GameSet {
    /// Whether the game with this one-based number is one of them.
    #[must_use]
    pub fn contains(&self, number: u64) -> bool {
        let word = usize::try_from(number / 64)
            .ok()
            .and_then(|word| self.0.get(word));
        word.is_some_and(|word| word >> (number % 64) & 1 == 1)
    }

    fn for_games(count: u64) -> Result<Self, OpenError> {
        let words = usize::try_from(count / 64 + 1).map_err(|_| OpenError::Damaged)?;
        Ok(Self(vec![0; words]))
    }

    /// Adds games whose numbers are at most the count that the set was made for.
    fn add(&mut self, numbers: &[u64]) {
        for number in numbers {
            if let Ok(word) = usize::try_from(number / 64) {
                self.0[word] |= 1 << (number % 64);
            }
        }
    }

    fn count(&self) -> u64 {
        self.0.iter().map(|word| u64::from(word.count_ones())).sum()
    }
}

/// The latest query and what is known about the games so far.
#[derive(Debug)]
pub(super) struct Answer {
    query: AnnotationQuery,
    read: GameSet,
    found: Arc<GameSet>,
}

impl AnnotationQuery {
    /// Drops what this annotation has from the things that a game still lacks.
    fn cross_off(&mut self, annotation: &Annotation<'_>, text: &SearchText) {
        match annotation {
            Annotation::Variation => self.cross_off_kind(AnnotationKind::Variation),
            Annotation::Symbol(symbol) => {
                if *symbol == AnnotationSymbol::NOVELTY {
                    self.cross_off_kind(AnnotationKind::Novelty);
                }
                if self.symbols.contains(symbol) {
                    self.symbols.clear();
                }
            }
            Annotation::Comment(comment) => {
                if self.kinds.contains(&AnnotationKind::Shape)
                    && shapes::split(comment).1 != Shapes::default()
                {
                    self.cross_off_kind(AnnotationKind::Shape);
                }
                if self.kinds.contains(&AnnotationKind::Comment) || !self.text.is_empty() {
                    let shown = MoveReadings::default().read_comment(comment);
                    if !shown.is_empty() {
                        self.cross_off_kind(AnnotationKind::Comment);
                    }
                    if text.is_in(&one_line(&shown)) {
                        self.text.clear();
                    }
                }
            }
        }
    }

    fn cross_off_kind(&mut self, found: AnnotationKind) {
        self.kinds.retain(|kind| *kind != found);
    }
}

/// A PGN file can break the lines of a comment anywhere between two words.
fn one_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

impl Database {
    /// Finds the games with these annotations among those whose row passes the test. The answer
    /// says nothing about other games. The collection keeps the latest answer, so asking again
    /// for the same annotations reads only games that no earlier test let pass.
    pub fn annotated_games(
        &self,
        query: &AnnotationQuery,
        among: impl Fn(&PgnGameRow) -> bool + Sync,
    ) -> Result<Arc<GameSet>, OpenError> {
        let mut kept = self
            .indexes
            .annotated
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        let (mut read, mut found) = match &*kept {
            Some(answer) if answer.query == *query => {
                if answer.read.count() == self.game_count() {
                    return Ok(Arc::clone(&answer.found));
                }
                (answer.read.clone(), GameSet::clone(&answer.found))
            }
            _ => {
                let none = GameSet::for_games(self.game_count())?;
                (none.clone(), none)
            }
        };
        let numbers = self.fold_rows(
            |numbers: &mut Vec<_>, row| {
                if !read.contains(row.number) && among(row) {
                    numbers.push(row.number);
                }
            },
            |numbers, mut later| numbers.append(&mut later),
        )?;
        let text = SearchText::new(&one_line(&query.text));
        let matching = self.read_shares(&numbers, |games, number| {
            let mut lacking = query.clone();
            games
                .annotated_at(number - 1)?
                .visit_annotations(|annotation| lacking.cross_off(&annotation, &text))?;
            Ok((lacking == AnnotationQuery::default()).then_some(number))
        })?;
        read.add(&numbers);
        found.add(&matching);
        let found = Arc::new(found);
        *kept = Some(Answer {
            query: query.clone(),
            read,
            found: Arc::clone(&found),
        });
        drop(kept);
        Ok(found)
    }
}
