//! Finds the games that several collections share.
//!
//! Two games are copies if their players, event, site, date, round, result, starting position
//! and main line are equal. Such games reach the same positions, so one table answers for every
//! position that is searched in the same collections.

use std::collections::HashMap;
use std::hash::{BuildHasher, RandomState};
use std::ops::{Range, RangeInclusive};
use std::sync::{Arc, PoisonError, Weak};

use shakmaty::{Chess, EnPassantMode, Position};

use crate::codec::{self, Decoder, Dictionary, Location, PositionRecord};
use crate::index_file::{Games, IndexFile, READERS, read_together};
use crate::positions::GameReader;
use crate::query::notation;
use crate::{Database, Indexes, OpenError, PgnGameRow, pgn_year};

/// The games that at least two of these collections hold.
#[derive(Debug)]
pub(super) struct SharedGames {
    sources: Vec<Weak<Indexes>>,
    /// Copies lie side by side, ordered by collection and number.
    games: Vec<SharedGame>,
    /// Which of these games are copies of each other.
    copies: Vec<Range<usize>>,
    /// For each collection the numbers of some games in ascending order, with their place in
    /// `copies`. A game is asked for in its smallest collection.
    asked: Vec<(Vec<u64>, Vec<usize>)>,
}

#[derive(Clone, Copy, Debug)]
pub(super) struct SharedGame {
    pub source: usize,
    /// The original one-based number.
    pub number: u64,
    pub year: Option<u16>,
}

impl SharedGame {
    pub(super) fn in_years(&self, years: Option<&RangeInclusive<u16>>) -> bool {
        years.is_none_or(|years| self.year.is_some_and(|year| years.contains(&year)))
    }
}

impl SharedGames {
    /// The table for these collections. The first of them keeps it for the next search.
    pub(super) fn of(sources: &[Database]) -> Result<Arc<Self>, OpenError> {
        let mut kept = sources[0]
            .indexes
            .shared_games
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        let handles: Vec<_> = sources
            .iter()
            .map(|source| Arc::downgrade(&source.indexes))
            .collect();
        if let Some(kept) = &*kept
            && kept.sources.len() == handles.len()
            && kept.sources.iter().zip(&handles).all(|(a, b)| a.ptr_eq(b))
        {
            return Ok(Arc::clone(kept));
        }
        let (games, copies) = find(sources)?;
        let mut asked = vec![Vec::new(); sources.len()];
        for (place, copies) in copies.iter().enumerate() {
            let smallest = games[copies.clone()]
                .iter()
                .min_by_key(|game| sources[game.source].game_count());
            if let Some(game) = smallest {
                asked[game.source].push((game.number, place));
            }
        }
        let asked = asked.into_iter().map(|mut asked| {
            asked.sort_unstable();
            asked.into_iter().unzip()
        });
        let shared = Arc::new(Self {
            sources: handles,
            games,
            copies,
            asked: asked.collect(),
        });
        *kept = Some(Arc::clone(&shared));
        Ok(shared)
    }

    /// The copies of each shared game with this position, followed by this move if one is given.
    pub(super) fn with_position(
        &self,
        sources: &[Database],
        target: &Chess,
        san: Option<&str>,
    ) -> Result<Vec<&[SharedGame]>, OpenError> {
        let mut found = Vec::new();
        for (source, (numbers, places)) in sources.iter().zip(&self.asked) {
            let mut asked = numbers.iter().zip(places);
            for number in source.games_with_position(numbers, target, san)? {
                if let Some((_, place)) = asked.find(|(asked, _)| **asked == number) {
                    found.push(&self.games[self.copies[*place].clone()]);
                }
            }
        }
        Ok(found)
    }
}

fn find(sources: &[Database]) -> Result<(Vec<SharedGame>, Vec<Range<usize>>), OpenError> {
    // Copies have equal rows, so only games with a row of another collection are read.
    let key = RandomState::new();
    let hash = |row: &PgnGameRow| {
        let named = |name: &str| !matches!(name.trim(), "" | "?" | "-");
        let row = (&row.white, &row.black, &row.date, &row.event, &row.result);
        (named(row.0) && named(row.1)).then(|| key.hash_one(row))
    };
    let mut order: Vec<_> = (0..sources.len()).collect();
    order.sort_by_key(|source| sources[*source].game_count());
    // The only collection with a row, or none if there are several.
    let mut holders: HashMap<u64, Option<usize>> = HashMap::new();
    let mut rows = vec![Vec::new(); sources.len()];
    for (rank, &source) in order.iter().enumerate() {
        // The rows of the largest collection need no memory unless a smaller one has them too.
        let last = rank + 1 == sources.len();
        let known = &holders;
        rows[source] = sources[source]
            .rows_by_hash(|row| hash(row).filter(|hash| !last || known.contains_key(hash)))?;
        for (_, hash) in &rows[source] {
            let holder = holders.entry(*hash).or_insert(Some(source));
            if *holder != Some(source) {
                *holder = None;
            }
        }
    }

    let keys = [RandomState::new(), RandomState::new()];
    let mut found = Vec::new();
    for (source, rows) in rows.into_iter().enumerate() {
        let candidates: Vec<_> = rows
            .into_iter()
            .filter(|(_, hash)| holders[hash].is_none())
            .map(|(number, _)| number)
            .collect();
        found.extend(sources[source].fingerprints(source, &candidates, &keys)?);
    }
    found.sort_unstable_by_key(|(fingerprint, game)| (*fingerprint, game.source, game.number));
    let mut games = Vec::new();
    let mut copies = Vec::new();
    for same in found.chunk_by(|a, b| a.0 == b.0) {
        if same[0].1.source != same[same.len() - 1].1.source {
            let first = games.len();
            games.extend(same.iter().map(|(_, game)| *game));
            copies.push(first..games.len());
        }
    }
    Ok((games, copies))
}

impl Database {
    /// The numbers of the games for whose row there is a hash.
    fn rows_by_hash(
        &self,
        hash: impl Fn(&PgnGameRow) -> Option<u64> + Sync,
    ) -> Result<Vec<(u64, u64)>, OpenError> {
        let mut found = Vec::new();
        let mut listed = 0;
        let mut start = Location::default();
        if let Some(index) = &self.index {
            let select = |rows: &mut Vec<_>, row: &PgnGameRow| {
                rows.extend(hash(row).map(|hash| (row.number, hash)));
            };
            let mut indexed = Vec::new();
            let take = |mut rows| indexed.append(&mut rows);
            if index.select_rows(select, take).is_ok() {
                found = indexed;
                listed = index.games;
                start = index.end;
            }
        }
        if listed < self.game_count() {
            let mut decoder = Decoder::for_few_games(self, listed, start)?;
            for number in listed + 1.. {
                let Some(row) = decoder.next_row(number)? else {
                    break;
                };
                found.extend(hash(&row).map(|hash| (number, hash)));
            }
        }
        Ok(found)
    }

    /// Reads these games of the collection at this place among the sources.
    fn fingerprints(
        &self,
        source: usize,
        numbers: &[u64],
        keys: &[RandomState; 2],
    ) -> Result<Vec<([u64; 2], SharedGame)>, OpenError> {
        // The tags of many games are read faster from memory.
        if numbers.len() as u64 > self.game_count() / 50 {
            Dictionary::loaded(self)?;
        }
        self.read_shares(numbers, |games, number| {
            let mut line = Vec::new();
            let record = games.at(number - 1)?.next_main_line(&mut line)?;
            let date = record.tags.iter().find(|tag| tag.name == "Date");
            let game = SharedGame {
                source,
                number,
                year: date.and_then(|tag| pgn_year(&tag.value)),
            };
            Ok(Some((record.fingerprint(&line, keys), game)))
        })
    }

    /// Those of these games that have the position, followed by this move if one is given.
    fn games_with_position(
        &self,
        numbers: &[u64],
        target: &Chess,
        san: Option<&str>,
    ) -> Result<Vec<u64>, OpenError> {
        if let Some(index) = &self.index {
            let listed = numbers.partition_point(|number| *number <= index.games);
            let (listed, added) = numbers.split_at(listed);
            if let Ok(mut found) = self.listed_with_position(index, listed, target, san) {
                found.extend(self.replay_for_position(added, target, san)?);
                return Ok(found);
            }
        }
        let mut asked = numbers.iter().copied().peekable();
        let mut possible = Vec::new();
        for candidate in self.position_candidates(target)? {
            while asked.next_if(|number| *number <= candidate).is_some() {}
            possible.extend(asked.next_if_eq(&(candidate + 1)));
        }
        self.replay_for_position(&possible, target, san)
    }

    fn listed_with_position(
        &self,
        index: &IndexFile,
        numbers: &[u64],
        target: &Chess,
        san: Option<&str>,
    ) -> Result<Vec<u64>, OpenError> {
        if numbers.is_empty() {
            return Ok(Vec::new());
        }
        match index.find(target)? {
            Games::Candidates(candidates) => {
                let mut numbers = numbers.to_vec();
                numbers.retain(|number| candidates.binary_search(&(number - 1)).is_ok());
                self.replay_for_position(&numbers, target, san)
            }
            Games::Common(list) => {
                let selected = list.selected(target, san)?;
                let mut found = Vec::new();
                let mut numbers = numbers.iter().copied().peekable();
                index.visit_all(&list, |game| {
                    let number = game.number + 1;
                    while numbers.next_if(|asked| *asked < number).is_some() {}
                    if numbers.next_if_eq(&number).is_some()
                        && selected.as_ref().is_none_or(|selected| selected[game.next])
                    {
                        found.push(number);
                    }
                })?;
                Ok(found)
            }
        }
    }

    fn replay_for_position(
        &self,
        numbers: &[u64],
        target: &Chess,
        san: Option<&str>,
    ) -> Result<Vec<u64>, OpenError> {
        self.read_shares(numbers, |games, number| {
            let mut line = Vec::new();
            let record = games
                .at(number - 1)?
                .next_position(target, &mut line, false, None)?
                .ok_or_else(codec::damaged)?;
            let matches = record.found.is_some_and(|found| {
                san.is_none_or(|san| found.next.is_some_and(|next| notation(next, target) == san))
            });
            Ok(matches.then_some(number))
        })
    }

    /// Reads these games in ascending order with several readers.
    fn read_shares<T: Send>(
        &self,
        numbers: &[u64],
        read: impl Fn(&mut GameReader<'_>, u64) -> Result<Option<T>, OpenError> + Sync,
    ) -> Result<Vec<T>, OpenError> {
        let shares: Vec<_> = numbers
            .chunks(numbers.len().div_ceil(2 * READERS).max(16))
            .collect();
        let found = read_together(&shares, |share| {
            let mut games = GameReader::new(self);
            let read = share
                .iter()
                .filter_map(|number| read(&mut games, *number).transpose());
            read.collect::<Result<Vec<_>, _>>()
                .map_err(|error| match error {
                    OpenError::Read(error) => error,
                    OpenError::NotDatabase | OpenError::Version { .. } | OpenError::Damaged => {
                        codec::damaged()
                    }
                })
        })?;
        Ok(found.into_iter().flatten().collect())
    }
}

impl PositionRecord {
    fn fingerprint(&self, line: &[u8], keys: &[RandomState; 2]) -> [u64; 2] {
        let tags = ["White", "Black", "Event", "Site", "Date", "Round", "Result"].map(|name| {
            self.tags
                .iter()
                .find(|tag| tag.name == name)
                .map(|tag| tag.value.as_str())
        });
        // Independent hashes for each table keep the full games out of memory.
        let setup = self.start.to_setup(EnPassantMode::Always);
        let identity = (tags, self.result, self.start.castles().mode(), setup, line);
        keys.each_ref().map(|key| key.hash_one(&identity))
    }
}
