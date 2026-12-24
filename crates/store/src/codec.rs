use std::borrow::Cow;
use std::collections::HashMap;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::ops::RangeInclusive;

use shakmaty::fen::Fen;
use shakmaty::uci::UciMove;
use shakmaty::{
    CastlingMode, Chess, Color, EnPassantMode, KnownOutcome, Outcome, Position, PositionError,
    Role, Setup, Square,
};
use zobrist_core::game::{AnnotationSymbol, Game, GameBuilder, Line, MainLine, Move, Tag};

use crate::{Database, PartReader, PgnGameRow, pgn_year, read_bytes};

pub(super) const GAME_WIDTH: u64 = 18;

const END_GAME: u8 = 0;
const MAIN_MOVE: u8 = 1;
const VARIATION_MOVE: u8 = 2;
const BEGIN_VARIATION: u8 = 3;
const END_VARIATION: u8 = 4;
const COMMENT: u8 = 5;
const SYMBOL: u8 = 6;

#[derive(Default)]
pub(super) struct Encoder {
    names: Texts,
    values: Texts,
    move_index: u64,
}

/// The texts that a part already holds, by their index in it.
#[derive(Default)]
struct Texts {
    known: HashMap<Box<str>, u64>,
    count: u64,
}

impl Texts {
    /// Remembers only the texts that later games `need`, because a large collection has millions.
    fn stored(mut part: impl BufRead, need: &impl Fn(&str) -> bool) -> io::Result<Self> {
        let mut texts = Self::default();
        while !part.fill_buf()?.is_empty() {
            let text = read_string(&mut part)?;
            if need(&text) {
                texts.known.insert(text.into_boxed_str(), texts.count);
            }
            texts.count += 1;
        }
        Ok(texts)
    }

    fn index(&mut self, part: &mut impl Write, text: &str) -> io::Result<u64> {
        if let Some(&index) = self.known.get(text) {
            return Ok(index);
        }
        let index = self.count;
        write_string(part, text)?;
        self.known.insert(text.into(), index);
        self.count += 1;
        Ok(index)
    }
}

impl Encoder {
    /// Continues after the games of a collection, with the tag names and values that the added
    /// games `need`.
    pub(super) fn after(earlier: &Database, need: impl Fn(&str) -> bool) -> io::Result<Self> {
        Ok(Self {
            names: Texts::stored(earlier.reader(3, 0)?, &need)?,
            values: Texts::stored(earlier.reader(4, 0)?, &need)?,
            move_index: Location::after(earlier).move_index,
        })
    }

    /// Continues after a collection with these tag names and this many tag values. Its values are
    /// not read, so the added games store theirs again.
    pub(super) fn after_values(
        earlier: &Database,
        names: impl BufRead,
        values: u64,
    ) -> io::Result<Self> {
        Ok(Self {
            names: Texts::stored(names, &|_| true)?,
            values: Texts {
                known: HashMap::new(),
                count: values,
            },
            move_index: Location::after(earlier).move_index,
        })
    }

    pub(super) fn values(&self) -> u64 {
        self.values.count
    }

    pub(super) fn push(&mut self, game: &Game, parts: &mut [impl Write; 7]) -> io::Result<()> {
        let [games, moves, starts, names, values, tags, annotations] = parts;
        tags.write_all(&(game.tags().len() as u64).to_le_bytes())?;
        for tag in game.tags() {
            let name = self.names.index(names, &tag.name)?;
            let value = self.values.index(values, &tag.value)?;
            tags.write_all(&name.to_le_bytes())?;
            tags.write_all(&value.to_le_bytes())?;
        }

        let start = game.start_position();
        let mode = start.castles().mode();
        let fen = Fen::from_position(start, EnPassantMode::Always);
        let has_start = mode.is_chess960() || *fen.as_setup() != Setup::initial();
        if has_start {
            starts.write_all(&[u8::from(mode.is_chess960())])?;
            write_string(starts, &fen.to_string())?;
        }

        let first = self.move_index;
        let annotated = match game.main_line() {
            MainLine::Empty { comments } => {
                write_comments(annotations, comments, false)?;
                !comments.is_empty()
            }
            MainLine::Moves(line) => {
                let mut annotated = false;
                for node in line.nodes() {
                    write_move(moves, node.played())?;
                    self.move_index = self.move_index.checked_add(1).ok_or_else(damaged)?;
                    annotated |= !node.comments_before().is_empty()
                        || !node.comments_after().is_empty()
                        || !node.annotation_symbols().is_empty()
                        || !node.variations().is_empty();
                }
                if annotated {
                    write_line(annotations, line, true)?;
                }
                annotated
            }
        };
        if annotated {
            annotations.write_all(&[END_GAME])?;
        }
        games.write_all(&first.to_le_bytes())?;
        games.write_all(&(self.move_index - first).to_le_bytes())?;
        games.write_all(&[
            result_code(game.result()),
            u8::from(has_start) | (u8::from(annotated) << 1),
        ])
    }
}

pub(super) fn result_code(result: Outcome) -> u8 {
    match result {
        Outcome::Unknown => 0,
        Outcome::Known(KnownOutcome::Decisive {
            winner: Color::White,
        }) => 1,
        Outcome::Known(KnownOutcome::Decisive {
            winner: Color::Black,
        }) => 2,
        Outcome::Known(KnownOutcome::Draw) => 3,
    }
}

pub(super) fn result_from_code(code: u8) -> io::Result<Outcome> {
    Ok(match code {
        0 => Outcome::Unknown,
        1 => KnownOutcome::Decisive {
            winner: Color::White,
        }
        .into(),
        2 => KnownOutcome::Decisive {
            winner: Color::Black,
        }
        .into(),
        3 => KnownOutcome::Draw.into(),
        _ => return Err(damaged()),
    })
}

fn write_line(output: &mut impl Write, line: &Line, main: bool) -> io::Result<()> {
    let mut uninterrupted = false;
    for node in line.nodes() {
        write_comments(output, node.comments_before(), uninterrupted)?;
        uninterrupted = node.variations().is_empty();
        if main {
            output.write_all(&[MAIN_MOVE])?;
        } else {
            output.write_all(&[VARIATION_MOVE])?;
            write_move(output, node.played())?;
        }
        for symbol in node.annotation_symbols() {
            output.write_all(&[SYMBOL, symbol.0])?;
        }
        write_comments(output, node.comments_after(), false)?;
        for variation in node.variations() {
            output.write_all(&[BEGIN_VARIATION])?;
            write_line(output, variation, false)?;
            output.write_all(&[END_VARIATION])?;
        }
    }
    Ok(())
}

fn write_comments(
    output: &mut impl Write,
    comments: &[String],
    needs_before_marker: bool,
) -> io::Result<()> {
    for comment in comments {
        output.write_all(&[COMMENT])?;
        write_string(
            output,
            &zobrist_core::comment::movetext(comment, needs_before_marker),
        )?;
    }
    Ok(())
}

fn write_string(output: &mut impl Write, text: &str) -> io::Result<()> {
    output.write_all(&(text.len() as u64).to_le_bytes())?;
    output.write_all(text.as_bytes())
}

fn write_move(output: &mut impl Write, played: Move) -> io::Result<()> {
    let word = match played {
        Move::Null => u16::MAX,
        Move::Legal(chess_move) => {
            let from = chess_move.from().ok_or_else(damaged)?;
            let promotion = chess_move.promotion().map_or(0, u16::from);
            u16::from(from) | (u16::from(chess_move.to()) << 6) | (promotion << 12)
        }
    };
    output.write_all(&word.to_le_bytes())
}

#[derive(Debug)]
pub(super) struct Dictionary {
    names: Vec<Box<str>>,
    values: Values,
}

#[derive(Debug)]
enum Values {
    Loaded(Vec<Box<str>>),
    // A prepared reader shares just the ends of the validated UTF-8 strings.
    Offsets(Vec<u32>),
    // The index file finds the first of these values one by one. Later games added the others.
    Indexed { listed: usize, added: Vec<Box<str>> },
}

impl Dictionary {
    pub(super) fn loaded(database: &Database) -> io::Result<&Self> {
        let dictionary = &database.indexes.dictionary;
        if let Some(loaded) = dictionary.get() {
            return Ok(loaded);
        }
        let loaded = Self {
            names: read_dictionary(database.reader(3, 0)?)?,
            values: Values::Loaded(read_dictionary(database.reader(4, 0)?)?),
        };
        Ok(dictionary.get_or_init(|| loaded))
    }

    /// Reads values on demand if an index allows it. A large collection has gigabytes of them.
    fn on_demand(database: &Database) -> io::Result<&Self> {
        let Some(index) = &database.index else {
            return Self::loaded(database);
        };
        if let Some(loaded) = database.indexes.dictionary.get().or(index.dictionary.get()) {
            return Ok(loaded);
        }
        let dictionary = Self {
            names: read_dictionary(database.reader(3, 0)?)?,
            values: Values::Indexed {
                listed: usize::try_from(index.values).map_err(|_| damaged())?,
                added: read_dictionary(database.reader(4, index.values_length)?)?,
            },
        };
        Ok(index.dictionary.get_or_init(|| dictionary))
    }

    /// Knows only the values that follow the first `listed` ones, for games that use no others.
    pub(super) fn of_added(database: &Database, listed: u64, length: u64) -> io::Result<Self> {
        Ok(Self {
            names: read_dictionary(database.reader(3, 0)?)?,
            values: Values::Indexed {
                listed: usize::try_from(listed).map_err(|_| damaged())?,
                added: read_dictionary(database.reader(4, length)?)?,
            },
        })
    }

    fn values(&self) -> usize {
        match &self.values {
            Values::Loaded(values) => values.len(),
            Values::Offsets(ends) => ends.len(),
            Values::Indexed { listed, added } => listed + added.len(),
        }
    }

    fn value<'a>(&'a self, database: &'a Database, index: usize) -> io::Result<Cow<'a, str>> {
        match &self.values {
            // An index file can claim more values than the collection has.
            Values::Loaded(values) => {
                let value = values.get(index).ok_or_else(damaged)?;
                Ok(Cow::Borrowed(value))
            }
            Values::Offsets(ends) => {
                let start = index.checked_sub(1).map_or(0, |previous| ends[previous]) + 8;
                // Bypass read-ahead for one dictionary entry at an unrelated offset.
                let bytes = database
                    .part_reader(4, u64::from(start))?
                    .read_vec(u64::from(ends[index] - start))?;
                String::from_utf8(bytes)
                    .map(Cow::Owned)
                    .map_err(|_| damaged())
            }
            Values::Indexed { listed, added } => {
                if let Some(later) = index.checked_sub(*listed) {
                    return Ok(Cow::Borrowed(&added[later]));
                }
                let near = database.index.as_ref().ok_or_else(damaged)?;
                if let Ok(value) = near.value(database, index as u64) {
                    return Ok(Cow::Owned(value));
                }
                // The index file is damaged here.
                Self::loaded(database)?.value(database, index)
            }
        }
    }

    pub(super) fn for_search(database: &Database) -> io::Result<Self> {
        const MAX_VALUES: usize = 32 * 1024 * 1024;
        let length = database.parts[4].length;
        if database.parts[3].length > 1024 * 1024 || length > u64::from(u32::MAX) {
            return Err(crate::positions::too_large());
        }
        let mut part = database.reader(4, 0)?;
        let mut ends = Vec::new();
        let limit = MAX_VALUES.min(usize::try_from(length / 8).map_err(|_| damaged())?);
        ends.try_reserve_exact(limit).map_err(io::Error::other)?;
        let mut offset = 0;
        while !part.fill_buf()?.is_empty() {
            if ends.len() == limit {
                return Err(crate::positions::too_large());
            }
            let size = u64::from_le_bytes(read_bytes(&mut part)?);
            if size > 1024 * 1024 {
                return Err(crate::positions::too_large());
            }
            let mut bytes = vec![0; usize::try_from(size).map_err(|_| damaged())?];
            part.read_exact(&mut bytes)?;
            std::str::from_utf8(&bytes).map_err(|_| damaged())?;
            offset += size + 8;
            ends.push(u32::try_from(offset).map_err(|_| damaged())?);
        }
        Ok(Self {
            names: read_dictionary(database.reader(3, 0)?)?,
            values: Values::Offsets(ends),
        })
    }
}

#[derive(Clone, Copy, Debug, Default)]
pub(super) struct Location {
    pub move_index: u64,
    pub starts: u64,
    pub tags: u64,
    pub annotations: u64,
}

impl Location {
    /// Where the first game added to this collection starts.
    pub(super) fn after(earlier: &Database) -> Self {
        let [_, moves, starts, _, _, tags, annotations] = earlier.parts.map(|part| part.length);
        Self {
            move_index: moves / 2,
            starts,
            tags,
            annotations,
        }
    }
}

type Reader<'file> = BufReader<PartReader<'file>>;

pub(super) struct Decoder<'file> {
    games: Reader<'file>,
    moves: Reader<'file>,
    starts: Reader<'file>,
    tags: Reader<'file>,
    annotations: Reader<'file>,
    dictionary: &'file Dictionary,
    pending_tags: Vec<(&'file str, usize)>,
    database: &'file Database,
    remaining: u64,
    move_index: u64,
}

pub(super) struct PositionRecord {
    pub start: Chess,
    pub result: Outcome,
    pub tags: Vec<Tag>,
    pub found: Option<Occurrence>,
}

pub(super) struct IndexedGame {
    pub row: PgnGameRow,
    pub result: Outcome,
    pub moves: u64,
    /// The length of the set-up position in its part, or zero for the standard opening position.
    pub start_bytes: u64,
}

pub(super) struct Occurrence {
    pub ply: usize,
    pub next: Option<Move>,
}

impl<'file> Decoder<'file> {
    pub(super) fn new(
        database: &'file Database,
        index: u64,
        location: Location,
    ) -> io::Result<Self> {
        Self::with_dictionary(database, Dictionary::loaded(database)?, index, location)
    }

    /// For the tags of a few games, which need not wait for those of all games.
    pub(super) fn for_few_games(
        database: &'file Database,
        index: u64,
        location: Location,
    ) -> io::Result<Self> {
        Self::with_dictionary(database, Dictionary::on_demand(database)?, index, location)
    }

    pub(super) fn with_dictionary(
        database: &'file Database,
        dictionary: &'file Dictionary,
        index: u64,
        location: Location,
    ) -> io::Result<Self> {
        let remaining = database
            .game_count()
            .checked_sub(index)
            .ok_or_else(damaged)?;
        Ok(Self {
            games: database.reader(0, index * GAME_WIDTH)?,
            moves: database.reader(1, location.move_index.checked_mul(2).ok_or_else(damaged)?)?,
            starts: database.reader(2, location.starts)?,
            tags: database.reader(5, location.tags)?,
            annotations: database.reader(6, location.annotations)?,
            dictionary,
            pending_tags: Vec::new(),
            database,
            remaining,
            move_index: location.move_index,
        })
    }

    pub(super) fn location(&self) -> Location {
        let offset = |reader: &Reader<'_>| {
            let part = reader.get_ref();
            part.position - reader.buffer().len() as u64
        };
        Location {
            move_index: self.move_index,
            starts: offset(&self.starts),
            tags: offset(&self.tags),
            annotations: offset(&self.annotations),
        }
    }

    pub(super) fn skip_row(&mut self) -> io::Result<()> {
        self.header()?;
        self.skip_tags()?;
        self.remaining -= 1;
        Ok(())
    }

    pub(super) fn next_row(&mut self, number: u64) -> io::Result<Option<PgnGameRow>> {
        if self.remaining == 0 {
            self.check_row_end()?;
            return Ok(None);
        }
        let (_, result, _) = self.header()?;
        let tags = self.read_tags()?;
        self.remaining -= 1;
        Ok(Some(PgnGameRow::from_tags(number, &tags, result)))
    }

    pub(super) fn check_row_end(&mut self) -> io::Result<()> {
        if !self.games.fill_buf()?.is_empty() || !self.tags.fill_buf()?.is_empty() {
            return Err(damaged());
        }
        Ok(())
    }

    fn header(&mut self) -> io::Result<(u64, Outcome, u8)> {
        if u64::from_le_bytes(read_bytes(&mut self.games)?) != self.move_index {
            return Err(damaged());
        }
        let count = u64::from_le_bytes(read_bytes(&mut self.games)?);
        self.move_index = self.move_index.checked_add(count).ok_or_else(damaged)?;
        let [result, flags] = read_bytes(&mut self.games)?;
        let result = result_from_code(result)?;
        if flags > 3 {
            return Err(damaged());
        }
        Ok((count, result, flags))
    }

    fn read_tags(&mut self) -> io::Result<Vec<Tag>> {
        let mut tags = Vec::new();
        self.collect_tags(Some(&mut tags), None)?;
        Ok(tags)
    }

    fn skip_tags(&mut self) -> io::Result<()> {
        self.collect_tags(None, None)?;
        Ok(())
    }

    fn read_tag(&mut self) -> io::Result<(&'file str, usize)> {
        let name = read_reference(&mut self.tags, &self.dictionary.names)?;
        let index = usize::try_from(u64::from_le_bytes(read_bytes(&mut self.tags)?))
            .map_err(|_| damaged())?;
        if index >= self.dictionary.values() {
            return Err(damaged());
        }
        Ok((name, index))
    }

    fn value(&self, index: usize) -> io::Result<Cow<'_, str>> {
        self.dictionary.value(self.database, index)
    }

    fn collect_tags(
        &mut self,
        tags: Option<&mut Vec<Tag>>,
        years: Option<&RangeInclusive<u16>>,
    ) -> io::Result<bool> {
        let count = u64::from_le_bytes(read_bytes(&mut self.tags)?);
        let mut tags = tags;
        let Some(years) = years else {
            for _ in 0..count {
                let (name, index) = self.read_tag()?;
                if let Some(output) = &mut tags {
                    output.push(Tag {
                        name: name.to_owned(),
                        value: self.value(index)?.into_owned(),
                    });
                }
            }
            return Ok(true);
        };
        self.pending_tags.clear();
        // Date can appear last. Validate every reference but defer reading values.
        let mut in_range = None;
        for _ in 0..count {
            let (name, index) = self.read_tag()?;
            if in_range.is_none() && name == "Date" {
                in_range =
                    Some(pgn_year(&self.value(index)?).is_some_and(|year| years.contains(&year)));
            }
            if tags.is_some() && in_range != Some(false) {
                self.pending_tags.push((name, index));
            }
        }
        if in_range != Some(true) {
            return Ok(false);
        }
        if let Some(output) = tags {
            for &(name, index) in &self.pending_tags {
                output.push(Tag {
                    name: name.to_owned(),
                    value: self.value(index)?.into_owned(),
                });
            }
        }
        Ok(true)
    }

    fn start(&mut self, flags: u8) -> io::Result<Chess> {
        if flags & 1 == 0 {
            Ok(Chess::new())
        } else {
            read_start(&mut self.starts)
        }
    }

    pub(super) fn check_main_lines_end(&mut self) -> io::Result<()> {
        for part in [
            &mut self.games,
            &mut self.moves,
            &mut self.starts,
            &mut self.tags,
        ] {
            if !part.fill_buf()?.is_empty() {
                return Err(damaged());
            }
        }
        Ok(())
    }

    pub(super) fn inspect_main_line(
        &mut self,
        mut inspect: impl FnMut(&Chess, Option<shakmaty::Move>),
    ) -> io::Result<()> {
        let (count, _, flags) = self.header()?;
        let mut position = self.start(flags)?;
        self.skip_tags()?;
        for _ in 0..count {
            let played = read_main_move(&mut self.moves, &position)?;
            inspect(&position, played);
            advance(&mut position, played)?;
        }
        inspect(&position, None);
        self.remaining -= 1;
        Ok(())
    }

    /// Validates one main line and adds each of its positions to the signature.
    pub(super) fn sign_main_line(
        &mut self,
        signature: &mut crate::positions::Signature<'_>,
    ) -> io::Result<()> {
        let (count, result, flags) = self.header()?;
        let mut position = self.start(flags)?;
        self.skip_tags()?;
        for _ in 0..count {
            let legal = read_main_move(&mut self.moves, &position)?;
            let played = legal.map_or(Move::Null, Move::Legal);
            signature.add(&position, Some(played), result);
            advance(&mut position, legal)?;
        }
        signature.add(&position, None, result);
        self.remaining -= 1;
        Ok(())
    }

    /// Reads one game of a validated collection up to the first occurrence of the target.
    pub(super) fn next_position(
        &mut self,
        target: &Chess,
        line: &mut Vec<u8>,
        keep_tags: bool,
        years: Option<&RangeInclusive<u16>>,
    ) -> io::Result<Option<PositionRecord>> {
        if self.remaining == 0 {
            self.check_main_lines_end()?;
            return Ok(None);
        }
        let mut record = self.read_line(line)?;
        let mut position = record.start.clone();
        let mut moves = line.as_slice();
        let required = crate::positions::home_pawns(target);
        for ply in 0..line.len() / 2 {
            if required & !crate::positions::home_pawns(&position) != 0 {
                break;
            }
            let legal = read_main_move(&mut moves, &position)?;
            if position == *target {
                record.found = Some(Occurrence {
                    ply,
                    next: Some(legal.map_or(Move::Null, Move::Legal)),
                });
                break;
            }
            advance(&mut position, legal)?;
        }
        if record.found.is_none() && position == *target {
            record.found = Some(Occurrence {
                ply: line.len() / 2,
                next: None,
            });
        }
        if record.found.is_some() {
            if !self.collect_tags(keep_tags.then_some(&mut record.tags), years)? {
                record.found = None;
            }
        } else {
            self.skip_tags()?;
        }
        Ok(Some(record))
    }

    /// Reads the main line and the tags of the next game without replaying it.
    pub(super) fn next_main_line(&mut self, line: &mut Vec<u8>) -> io::Result<PositionRecord> {
        let mut record = self.read_line(line)?;
        record.tags = self.read_tags()?;
        Ok(record)
    }

    /// Keeps the compact main line, which also identifies copies in other collections.
    fn read_line(&mut self, line: &mut Vec<u8>) -> io::Result<PositionRecord> {
        let (count, result, flags) = self.header()?;
        let record = PositionRecord {
            start: self.start(flags)?,
            result,
            tags: Vec::new(),
            found: None,
        };
        self.remaining = self.remaining.checked_sub(1).ok_or_else(damaged)?;
        let bytes = count.checked_mul(2).ok_or_else(damaged)?;
        line.clear();
        if self.moves.by_ref().take(bytes).read_to_end(line)? as u64 != bytes {
            return Err(damaged());
        }
        Ok(record)
    }

    pub(super) fn skip_position(&mut self) -> io::Result<()> {
        let (count, _, flags) = self.header()?;
        self.start(flags)?;
        self.skip_tags()?;
        self.skip_moves(count)?;
        self.remaining -= 1;
        Ok(())
    }

    fn skip_moves(&mut self, count: u64) -> io::Result<()> {
        let bytes = count.checked_mul(2).ok_or_else(damaged)?;
        if io::copy(&mut self.moves.by_ref().take(bytes), &mut io::sink())? != bytes {
            return Err(damaged());
        }
        Ok(())
    }

    pub(super) fn skip_game(&mut self, validated_line: bool) -> io::Result<()> {
        let (count, _, flags) = self.header()?;
        let mut position = self.start(flags)?;
        self.skip_tags()?;
        if flags & 2 != 0 {
            let mut builder = GameBuilder::new(Vec::new(), position);
            read_annotations(&mut self.annotations, &mut self.moves, &mut builder, count)?;
        } else if validated_line {
            self.skip_moves(count)?;
        } else {
            // A valid checksum does not guarantee legal moves. Verify the prefix once
            // without allocating a tree of nodes and comments for every game.
            for _ in 0..count {
                let played = read_main_move(&mut self.moves, &position)?;
                advance(&mut position, played)?;
            }
        }
        self.remaining -= 1;
        Ok(())
    }

    /// Skips one whole game, so that [`Self::location`] also names the next annotations.
    pub(super) fn skip_stored_game(&mut self) -> io::Result<()> {
        let (count, _, flags) = self.header()?;
        self.start(flags)?;
        self.skip_tags()?;
        self.skip_moves(count)?;
        if flags & 2 != 0 {
            skip_annotations(&mut self.annotations)?;
        }
        self.remaining -= 1;
        Ok(())
    }

    /// Validates one main line and visits each position with its ply and the stored next move.
    pub(super) fn index_game(
        &mut self,
        number: u64,
        mut visit: impl FnMut(&Chess, u64, Option<u16>),
    ) -> io::Result<IndexedGame> {
        let (moves, result, flags) = self.header()?;
        let before = self.location().starts;
        let mut position = self.start(flags)?;
        let start_bytes = self.location().starts - before;
        let row = PgnGameRow::from_tags(number, &self.read_tags()?, result);
        for ply in 0..moves {
            let word = u16::from_le_bytes(read_bytes(&mut self.moves)?);
            let played = legal_move(word, &position)?;
            visit(&position, ply, Some(word));
            advance(&mut position, played)?;
        }
        visit(&position, moves, None);
        self.remaining -= 1;
        Ok(IndexedGame {
            row,
            result,
            moves,
            start_bytes,
        })
    }

    pub(super) fn next_game(&mut self) -> io::Result<Option<Game>> {
        if self.remaining == 0 {
            self.check_end()?;
            return Ok(None);
        }
        let (count, result, flags) = self.header()?;
        let start = self.start(flags)?;

        let tags = self.read_tags()?;
        let mut builder = GameBuilder::new(tags, start);
        if flags & 2 == 0 {
            for _ in 0..count {
                read_move(&mut self.moves, &mut builder)?;
            }
        } else {
            read_annotations(&mut self.annotations, &mut self.moves, &mut builder, count)?;
        }
        self.remaining -= 1;
        if self.remaining == 0 {
            self.check_end()?;
        }
        Ok(Some(builder.finish(result)))
    }

    pub(super) fn check_end(&mut self) -> io::Result<()> {
        for part in [
            &mut self.games,
            &mut self.moves,
            &mut self.starts,
            &mut self.tags,
            &mut self.annotations,
        ] {
            if !part.fill_buf()?.is_empty() {
                return Err(damaged());
            }
        }
        Ok(())
    }
}

fn read_start(starts: &mut impl BufRead) -> io::Result<Chess> {
    let mode = match read_bytes(starts)? {
        [0] => CastlingMode::Standard,
        [1] => CastlingMode::Chess960,
        _ => return Err(damaged()),
    };
    let fen: Fen = read_string(starts)?.parse().map_err(|_| damaged())?;
    // These two conditions can be present in a Chess that a caller supplies.
    fen.into_position(mode)
        .or_else(PositionError::ignore_too_much_material)
        .or_else(PositionError::ignore_impossible_check)
        .map_err(|_| damaged())
}

fn read_annotations(
    annotations: &mut impl BufRead,
    moves: &mut impl Read,
    builder: &mut GameBuilder,
    mut main_moves: u64,
) -> io::Result<()> {
    let mut depth = 0_u32;
    let mut has_move = false;
    loop {
        match read_bytes(annotations)? {
            [END_GAME] if depth == 0 && main_moves == 0 => return Ok(()),
            [MAIN_MOVE] if depth == 0 && main_moves > 0 => {
                read_move(moves, builder)?;
                main_moves -= 1;
                has_move = true;
            }
            [VARIATION_MOVE] if depth > 0 => {
                read_move(annotations, builder)?;
                has_move = true;
            }
            [BEGIN_VARIATION] => {
                builder.begin_variation().map_err(|_| damaged())?;
                depth += 1;
                has_move = false;
            }
            [END_VARIATION] if depth > 0 && has_move => {
                builder.end_variation();
                depth -= 1;
            }
            [COMMENT] => builder.movetext_comment(read_string(annotations)?),
            [SYMBOL] => builder
                .annotate(AnnotationSymbol(read_bytes::<1>(annotations)?[0]))
                .map_err(|_| damaged())?,
            _ => return Err(damaged()),
        }
    }
}

fn read_move(input: &mut impl Read, builder: &mut GameBuilder) -> io::Result<()> {
    builder
        .play_uci(coordinates(u16::from_le_bytes(read_bytes(input)?))?)
        .map_err(|_| damaged())
}

/// Steps over the instructions of one game. Reading the game checks what they mean.
fn skip_annotations(annotations: &mut impl BufRead) -> io::Result<()> {
    loop {
        let operand = match read_bytes(annotations)? {
            [END_GAME] => return Ok(()),
            [MAIN_MOVE | BEGIN_VARIATION | END_VARIATION] => 0,
            [VARIATION_MOVE] => 2,
            [COMMENT] => u64::from_le_bytes(read_bytes(annotations)?),
            [SYMBOL] => 1,
            _ => return Err(damaged()),
        };
        if io::copy(&mut annotations.by_ref().take(operand), &mut io::sink())? != operand {
            return Err(damaged());
        }
    }
}

/// Replays one main line of an indexed collection up to the first occurrence of the target.
pub(super) fn find_position(
    database: &Database,
    location: Location,
    moves: u64,
    set_up: bool,
    target: &Chess,
) -> io::Result<Option<Occurrence>> {
    let mut position = if set_up {
        read_start(&mut database.reader(2, location.starts)?)?
    } else {
        Chess::new()
    };
    let bytes = moves.checked_mul(2).ok_or_else(damaged)?;
    let first = location.move_index.checked_mul(2).ok_or_else(damaged)?;
    let line = database.part_reader(1, first)?.read_vec(bytes)?;
    let mut line = line.as_slice();
    let required = crate::positions::home_pawns(target);
    for ply in 0.. {
        let found = position == *target;
        if line.is_empty() {
            return Ok(found.then_some(Occurrence { ply, next: None }));
        }
        if required & !crate::positions::home_pawns(&position) != 0 {
            break;
        }
        let legal = read_main_move(&mut line, &position)?;
        if found {
            return Ok(Some(Occurrence {
                ply,
                next: Some(legal.map_or(Move::Null, Move::Legal)),
            }));
        }
        advance(&mut position, legal)?;
    }
    Ok(None)
}

// Standard starts need only a fixed-size game header and the compact move stream.
// Setup games need the decoder's separate start-position cursor.
fn standard_moves(database: &Database, number: u64) -> io::Result<Option<(PartReader<'_>, u64)>> {
    let mut entry = database.part_reader(0, number * GAME_WIDTH)?;
    let header = read_bytes::<18>(&mut entry)?;
    let mut fields = header.as_slice();
    let offset = u64::from_le_bytes(read_bytes(&mut fields)?);
    let length = u64::from_le_bytes(read_bytes(&mut fields)?);
    let [_, flags] = read_bytes(&mut fields)?;
    if flags & 1 != 0 {
        return Ok(None);
    }
    let moves = database.part_reader(1, offset.checked_mul(2).ok_or_else(damaged)?)?;
    Ok(Some((moves, length)))
}

// Only run after full validation. Most filter candidates miss. Avoid seeking into
// the much larger tag stream and decoding intervening games until a line matches.
pub(super) fn possible_match(
    database: &Database,
    number: u64,
    target: &Chess,
    line: &mut Vec<u8>,
) -> io::Result<bool> {
    let Some((mut moves, length)) = standard_moves(database, number)? else {
        return Ok(true);
    };
    let bytes =
        usize::try_from(length.checked_mul(2).ok_or_else(damaged)?).map_err(|_| damaged())?;
    line.resize(bytes, 0);
    moves.read_exact(line)?;
    let mut board = Chess::new();
    let required = crate::positions::home_pawns(target);
    let mut moves = line.as_slice();
    while board != *target {
        if moves.is_empty() || required & !crate::positions::home_pawns(&board) != 0 {
            return Ok(false);
        }
        let played = read_main_move(&mut moves, &board)?;
        advance(&mut board, played)?;
    }
    Ok(true)
}

pub(super) fn sample_opening(
    database: &Database,
    number: u64,
    mut visit: impl FnMut(&Chess),
) -> io::Result<()> {
    let Some((moves, length)) = standard_moves(database, number)? else {
        return Ok(());
    };
    let mut moves = BufReader::new(moves);
    let mut board = Chess::new();
    for ply in 0..12 {
        if crate::positions::home_pawns(&board).count_ones() < 12 {
            break;
        }
        visit(&board);
        if ply == length {
            break;
        }
        let Some(played) = read_main_move(&mut moves, &board)? else {
            break;
        };
        board.play_unchecked(played);
    }
    Ok(())
}

fn read_main_move(input: &mut impl Read, position: &Chess) -> io::Result<Option<shakmaty::Move>> {
    legal_move(u16::from_le_bytes(read_bytes(input)?), position)
}

/// The stored move in this position, or none for a null move.
pub(super) fn legal_move(word: u16, position: &Chess) -> io::Result<Option<shakmaty::Move>> {
    let coordinates = coordinates(word)?;
    if coordinates == UciMove::Null {
        Ok(None)
    } else {
        coordinates
            .to_move(position)
            .map(Some)
            .map_err(|_| damaged())
    }
}

fn advance(position: &mut Chess, played: Option<shakmaty::Move>) -> io::Result<()> {
    match played {
        Some(legal) => position.play_unchecked(legal),
        None => *position = position.clone().swap_turn().map_err(|_| damaged())?,
    }
    Ok(())
}

fn coordinates(word: u16) -> io::Result<UciMove> {
    Ok(if word == u16::MAX {
        UciMove::Null
    } else {
        let promotion = match word >> 12 {
            0 => None,
            2 => Some(Role::Knight),
            3 => Some(Role::Bishop),
            4 => Some(Role::Rook),
            5 => Some(Role::Queen),
            _ => return Err(damaged()),
        };
        UciMove::Normal {
            from: Square::new(u32::from(word & 63)),
            to: Square::new(u32::from((word >> 6) & 63)),
            promotion,
        }
    })
}

fn read_dictionary(mut part: impl BufRead) -> io::Result<Vec<Box<str>>> {
    let mut entries = Vec::new();
    while !part.fill_buf()?.is_empty() {
        entries.push(read_string(&mut part)?.into_boxed_str());
    }
    Ok(entries)
}

fn read_reference<'a>(part: &mut impl Read, dictionary: &'a [Box<str>]) -> io::Result<&'a str> {
    let index = usize::try_from(u64::from_le_bytes(read_bytes(part)?)).map_err(|_| damaged())?;
    dictionary.get(index).map(AsRef::as_ref).ok_or_else(damaged)
}

fn read_string(input: &mut impl BufRead) -> io::Result<String> {
    let mut remaining =
        usize::try_from(u64::from_le_bytes(read_bytes(input)?)).map_err(|_| damaged())?;
    let mut bytes = Vec::new();
    while remaining > 0 {
        let buffer = input.fill_buf()?;
        let count = buffer.len().min(remaining);
        if count == 0 {
            return Err(damaged());
        }
        bytes.extend_from_slice(&buffer[..count]);
        input.consume(count);
        remaining -= count;
    }
    String::from_utf8(bytes).map_err(|_| damaged())
}

pub(super) fn damaged() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "damaged game data")
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use shakmaty::Chess;

    use crate::Database;

    #[test]
    fn prepared_miss_reads_only_the_header_and_main_line() {
        use std::sync::atomic::Ordering;
        use zobrist_core::game::GameBuilder;
        let database =
            Database::open_for_position_search(Path::new("tests/fixtures/clean.zobrist")).unwrap();
        let mut target = GameBuilder::new(Vec::new(), Chess::new());
        target.play("f3".parse().unwrap()).unwrap();
        let mut line = Vec::new();
        let before = database.indexes.bytes_read.load(Ordering::Relaxed);
        assert!(!super::possible_match(&database, 0, target.position(), &mut line).unwrap());
        assert_eq!(
            database.indexes.bytes_read.load(Ordering::Relaxed) - before,
            super::GAME_WIDTH + 7 * 2
        );
        assert!(super::possible_match(&database, 1, target.position(), &mut line).unwrap());
    }

    #[test]
    fn a_rejected_year_leaves_the_row_unallocated_for_the_next_match() {
        let database = Database::open(Path::new("tests/fixtures/clean.zobrist")).unwrap();
        let mut decoder = database.decoder().unwrap();
        let mut line = Vec::new();
        let first = decoder
            .next_position(&Chess::new(), &mut line, true, Some(&(2025..=2025)))
            .unwrap()
            .unwrap();
        assert!(first.found.is_none());
        assert_eq!(first.tags.capacity(), 0);
        let second = decoder
            .next_position(&Chess::new(), &mut line, true, Some(&(2024..=2024)))
            .unwrap()
            .unwrap();
        assert_eq!(second.found.unwrap().ply, 0);
        assert_eq!(second.tags.len(), 7);
        assert_eq!(second.tags[4].name, "White");
        assert_eq!(second.tags[4].value, "Gamma");
    }

    #[test]
    fn a_value_that_the_collection_lacks_is_damage() {
        let database = Database::open(Path::new("tests/fixtures/clean.zobrist")).unwrap();
        let dictionary = super::Dictionary::loaded(&database).unwrap();
        let last = dictionary.values() - 1;
        assert!(dictionary.value(&database, last).is_ok());
        let missing = dictionary.value(&database, last + 1).unwrap_err();
        assert_eq!(missing.kind(), std::io::ErrorKind::InvalidData);
    }
}
