//! Writes a collection of an earlier format version again in the current format.
//!
//! # File format, versions 2 and 3
//!
//! Zobrist wrote version 2 from version 0.4.0 on. These files differ from the current format in
//! three ways.
//!
//! - A segment is not packed. Its five parts are followed by one `u32` checksum for every 16 KiB of
//!   them, and its entry in a state lacks the number of packed bytes.
//! - A move takes a `u16`. Bits 0–5 give the start square and 6–11 the target square (a1 = 0,
//!   h1 = 7, h8 = 63). Bits 12–15 give the promotion (0 none, 2 knight, 3 bishop, 4 rook,
//!   5 queen). Castling targets the rook's square. The whole word `0xffff` is a null move.
//! - Their indexes have other layouts, which nothing reads any more.
//!
//! # File format, version 1
//!
//! Zobrist wrote these files up to version 0.3.0. All integers are little-endian and all
//! checksums IEEE CRC-32. A file starts with the eight bytes `ZOBRIST\0`, a `u32` version and the
//! `u64` number of bytes after the version. Seven parts follow without padding. The last 172
//! bytes are a table and its checksum. For each part the table holds the number of the part
//! (`u32`, from 1), its file offset, its length (both `u64`) and its checksum (`u32`).
//!
//! A string is a `u64` byte count followed by that many UTF-8 bytes. All indexes count from zero.
//!
//! | Part | Fields in file order |
//! | --- | --- |
//! | 1 Games | One 18-byte record per game. Bytes 0–7 give its first move index, 8–15 its main-line move count, 16 its result as in the current format, and 17 its flags (bit 0 start position, bit 1 annotations). |
//! | 2 Moves | As in version 2. |
//! | 3 Start positions | For each game with flag bit 0 set, one byte for the castling mode (0 standard, 1 Chess960), then a FEN string. |
//! | 4 Tag names | Strings. |
//! | 5 Tag values | Strings. |
//! | 6 Tags | For each game, a `u64` tag count followed by that many (`u64` name index, `u64` value index) pairs in tag order. |
//! | 7 Annotations | As in version 2, with strings as above. |

use std::fs::File;
use std::io::{self, BufRead, Read};
use std::mem;
use std::path::Path;
use std::sync::Arc;

use crc32fast::Hasher;
use zobrist_core::rules::{ChessMove, ChessPosition};

use crate::codec::{
    self, ANNOTATED, CHESS_960, Encoder, Header, RESULT, START, damaged, read_number, write_number,
};
use crate::compose::Replacement;
use crate::storage::{ANNOTATIONS, GAMES, MOVES, NAMES, PARTS, Place, Source, State, VALUES};
use crate::writer::Growth;
use crate::{Database, MAGIC, OpenError, PendingWrite, VERSION, read_bytes};

const FIRST_PART: u64 = 20;
const TABLE: usize = 7 * 24;
const GAME_WIDTH: u64 = 18;

/// Writes a collection of an earlier format version again in the current format.
///
/// The new file takes the place of the old one only after all its games have been read back. It
/// changes nothing if the file already has the current version.
pub fn upgrade_database(path: &Path, task: &PendingWrite) -> io::Result<()> {
    let path = std::path::absolute(path)?;
    let (replacement, file) = Replacement::of(&path, task)?;
    let source = Source::new(replacement.source.try_clone()?);
    let (growth, count) = match version(&source).map_err(io::Error::other)? {
        VERSION => return Ok(()),
        version @ 2.. => {
            let earlier = without_index(version, source).map_err(io::Error::other)?;
            (copy_segments(&earlier, file, task)?, earlier.game_count())
        }
        _ => copy_parts(parts(&source).map_err(io::Error::other)?, file)?,
    };
    let written = growth.finish(&path, task)?;
    written.replay(task)?;
    if written.game_count() != count {
        return Err(damaged());
    }
    let synced = replacement.publish(&path, written, task, |_| Ok(()))?;
    synced.map_or(Ok(()), Err)
}

/// Opens a collection of version 2 or 3 as if it had no index.
fn without_index(version: u32, source: Source) -> Result<Database, OpenError> {
    let place = Place::newest(&source, version)?;
    let mut state = State::of_version(version, &source, place)?;
    state.indexes.clear();
    Ok(Database {
        source: Arc::new(source),
        place,
        state: Arc::new(state),
        indexes: Arc::default(),
        index: None,
    })
}

/// Copies the games of version 2 or 3.
fn copy_segments(earlier: &Database, file: File, task: &PendingWrite) -> io::Result<Growth> {
    let mut growth = Growth::with_saves_of(earlier, file)?;
    let mut games = earlier.reader(GAMES, 0)?;
    let mut moves = earlier.reader(MOVES, 0)?;
    let mut annotations = earlier.reader(ANNOTATIONS, 0)?;
    let mut row = Vec::new();
    for stored in &earlier.state.segments {
        for number in 0..stored.segment.games {
            if number % 4096 == 0 {
                task.check()?;
            }
            row.clear();
            copy_row(&mut games, &mut row)?;
            let mut old = OldMoves {
                moves: &mut moves,
                annotations: &mut annotations,
                copy_text: copy_short_string,
            };
            old.copy(&row, &mut growth.parts)?;
            growth.games += 1;
            growth.write_full_segment()?;
        }
        for part in [NAMES, VALUES] {
            let mut texts = earlier.reader(part, stored.before[part])?;
            let length = stored.segment.lengths[part];
            copy_bytes(&mut texts, &mut growth.parts[part], length)?;
        }
        growth.write_full_segment()?;
    }
    for part in [&mut games, &mut moves, &mut annotations] {
        if !part.fill_buf()?.is_empty() {
            return Err(damaged());
        }
    }
    growth.encoder = Encoder::new(Vec::new(), earlier.state.values);
    Ok(growth)
}

/// Copies what Games holds for one game.
fn copy_row(games: &mut impl BufRead, row: &mut Vec<u8>) -> io::Result<()> {
    let [flags] = read_bytes(games)?;
    row.push(flags);
    write_number(row, read_number(games)?);
    if flags & START != 0 {
        copy_short_string(games, row)?;
    }
    let tags = read_number(games)?;
    write_number(row, tags);
    for _ in 0..tags.checked_mul(2).ok_or_else(damaged)? {
        write_number(row, read_number(games)?);
    }
    Ok(())
}

/// Copies a string whose length is a number.
fn copy_short_string(input: &mut impl BufRead, output: &mut Vec<u8>) -> io::Result<()> {
    let length = read_number(input)?;
    write_number(output, length);
    copy_bytes(input, output, length)
}

/// The moves of earlier versions, which are written shorter now. That takes the position of each.
struct OldMoves<'a, Input> {
    moves: &'a mut Input,
    annotations: &'a mut Input,
    /// Copies the text of a comment.
    copy_text: fn(&mut Input, &mut Vec<u8>) -> io::Result<()>,
}

impl<Input: BufRead> OldMoves<'_, Input> {
    /// Copies the game with this row, which counts its moves. The new row counts their bytes.
    fn copy(&mut self, row: &[u8], parts: &mut [Vec<u8>; PARTS]) -> io::Result<()> {
        let mut rest = row;
        let header = Header::read(&mut rest)?;
        let [games, moves, annotations, ..] = parts;
        let first_move = moves.len();
        self.copy_moves(&header, header.start(&mut &*rest)?, moves, annotations)?;
        games.push(row[0]);
        write_number(games, (moves.len() - first_move) as u64);
        games.extend_from_slice(rest);
        Ok(())
    }

    fn copy_moves(
        &mut self,
        header: &Header,
        mut position: ChessPosition,
        moves: &mut Vec<u8>,
        annotations: &mut Vec<u8>,
    ) -> io::Result<()> {
        if !header.annotated() {
            for _ in 0..header.moves {
                copy_move(self.moves, moves, &mut position, codec::write_move)?;
            }
            return Ok(());
        }
        let mut main_moves = header.moves;
        // The position before the last move of the line, where its variations begin.
        let mut before = position.clone();
        let mut outer = Vec::new();
        loop {
            let [instruction] = read_bytes(self.annotations)?;
            if instruction != codec::VARIATION_MOVE {
                annotations.push(instruction);
            }
            match instruction {
                codec::END_GAME if outer.is_empty() && main_moves == 0 => return Ok(()),
                codec::MAIN_MOVE if outer.is_empty() && main_moves > 0 => {
                    before = position.clone();
                    copy_move(self.moves, moves, &mut position, codec::write_move)?;
                    main_moves -= 1;
                }
                codec::VARIATION_MOVE if !outer.is_empty() => {
                    before = position.clone();
                    let write = codec::write_variation_move;
                    copy_move(self.annotations, annotations, &mut position, write)?;
                }
                codec::BEGIN_VARIATION => {
                    outer.push((before.clone(), mem::replace(&mut position, before.clone())));
                }
                codec::END_VARIATION => (before, position) = outer.pop().ok_or_else(damaged)?,
                codec::COMMENT => (self.copy_text)(self.annotations, annotations)?,
                codec::SYMBOL => copy_bytes(self.annotations, annotations, 1)?,
                _ => return Err(damaged()),
            }
        }
    }
}

/// Copies one move and plays it.
fn copy_move(
    input: &mut impl BufRead,
    output: &mut Vec<u8>,
    position: &mut ChessPosition,
    write: fn(&mut Vec<u8>, Option<ChessMove>, &ChessPosition) -> io::Result<()>,
) -> io::Result<()> {
    let word = u16::from_le_bytes(read_bytes(input)?);
    let played = codec::legal_move(word, position)?;
    write(output, played, position)?;
    codec::advance(position, played)
}

/// Copies the games of version 1. Returns also their number.
fn copy_parts(parts: [Part<'_>; 7], file: File) -> io::Result<(Growth, u64)> {
    let [
        mut games,
        mut moves,
        mut starts,
        mut names,
        mut values,
        mut tags,
        mut annotations,
    ] = parts;
    let mut growth = Growth::create(file)?;

    let count = games.left / GAME_WIDTH;
    let mut move_index = 0_u64;
    let mut row = Vec::new();
    for _ in 0..count {
        row.clear();
        copy_game(
            &mut games,
            &mut starts,
            &mut tags,
            &mut row,
            &mut move_index,
        )?;
        let mut old = OldMoves {
            moves: &mut moves,
            annotations: &mut annotations,
            copy_text: copy_string,
        };
        old.copy(&row, &mut growth.parts)?;
        growth.games += 1;
        growth.write_full_segment()?;
    }
    for part in [&games, &starts, &tags, &moves, &annotations] {
        part.check_end()?;
    }
    while !names.fill_buf()?.is_empty() {
        copy_string(&mut names, &mut growth.parts[NAMES])?;
    }
    names.check_end()?;
    let mut value_count = 0;
    while !values.fill_buf()?.is_empty() {
        copy_string(&mut values, &mut growth.parts[VALUES])?;
        value_count += 1;
        growth.write_full_segment()?;
    }
    values.check_end()?;
    growth.encoder = Encoder::new(Vec::new(), value_count);
    Ok((growth, count))
}

/// The format version of a collection that can be upgraded or has the current version.
fn version(source: &Source) -> Result<u32, OpenError> {
    let mut header = [0; 12];
    match source.read(&mut header, 0) {
        Ok(()) if header.starts_with(MAGIC) => {}
        Err(error) if error.kind() != io::ErrorKind::UnexpectedEof => {
            return Err(OpenError::Read(error));
        }
        _ => return Err(OpenError::NotDatabase),
    }
    let mut header = &header[MAGIC.len()..];
    match u32::from_le_bytes(read_bytes(&mut header)?) {
        found @ 1..=VERSION => Ok(found),
        found => Err(OpenError::Version {
            found,
            expected: VERSION,
        }),
    }
}

/// Finds the seven parts of a collection of version 1.
fn parts(source: &Source) -> Result<[Part<'_>; 7], OpenError> {
    let end = source.file.metadata()?.len();
    let table_offset = end
        .checked_sub(TABLE as u64 + 4)
        .filter(|offset| *offset >= FIRST_PART)
        .ok_or(OpenError::Damaged)?;
    let mut length = [0; 8];
    source.read(&mut length, 12)?;
    if u64::from_le_bytes(length) != end - 12 {
        return Err(OpenError::Damaged);
    }
    let mut table = [0; TABLE + 4];
    source.read(&mut table, table_offset)?;
    let (table, checksum) = table.split_at(TABLE);
    if crc32fast::hash(table).to_le_bytes() != *checksum {
        return Err(OpenError::Damaged);
    }
    let mut table = table;
    let mut next = FIRST_PART;
    let mut found = Vec::with_capacity(7);
    for kind in 1..=7 {
        let stored_kind = u32::from_le_bytes(read_bytes(&mut table)?);
        let offset = u64::from_le_bytes(read_bytes(&mut table)?);
        let length = u64::from_le_bytes(read_bytes(&mut table)?);
        let checksum = u32::from_le_bytes(read_bytes(&mut table)?);
        if stored_kind != kind || offset != next || length > table_offset - next {
            return Err(OpenError::Damaged);
        }
        next += length;
        found.push(Part {
            source,
            offset,
            left: length,
            buffer: Vec::new(),
            next: 0,
            read: Hasher::new(),
            checksum,
        });
    }
    let found = <[_; 7]>::try_from(found).map_err(|_| OpenError::Damaged)?;
    if next != table_offset || !found[0].left.is_multiple_of(GAME_WIDTH) {
        return Err(OpenError::Damaged);
    }
    Ok(found)
}

/// Reads one part from its start to its end, and compares its checksum there.
struct Part<'source> {
    source: &'source Source,
    /// Where the next bytes for the buffer lie, and how many follow them.
    offset: u64,
    left: u64,
    buffer: Vec<u8>,
    next: usize,
    read: Hasher,
    checksum: u32,
}

impl Part<'_> {
    /// Refuses a part whose bytes changed or that holds more than the games need.
    fn check_end(&self) -> io::Result<()> {
        if self.left > 0
            || self.next < self.buffer.len()
            || self.read.clone().finalize() != self.checksum
        {
            return Err(damaged());
        }
        Ok(())
    }
}

impl BufRead for Part<'_> {
    fn fill_buf(&mut self) -> io::Result<&[u8]> {
        const BUFFER: usize = 128 * 1024;
        if self.next == self.buffer.len() && self.left > 0 {
            let count = usize::try_from(self.left).map_or(BUFFER, |left| left.min(BUFFER));
            self.buffer.resize(count, 0);
            self.source.read(&mut self.buffer, self.offset)?;
            self.read.update(&self.buffer);
            self.next = 0;
            self.offset += count as u64;
            self.left -= count as u64;
        }
        Ok(&self.buffer[self.next..])
    }

    fn consume(&mut self, count: usize) {
        self.next += count;
    }
}

impl Read for Part<'_> {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        let available = self.fill_buf()?;
        let count = available.len().min(buffer.len());
        buffer[..count].copy_from_slice(&available[..count]);
        self.consume(count);
        Ok(count)
    }
}

fn copy_game(
    games: &mut Part<'_>,
    starts: &mut Part<'_>,
    tags: &mut Part<'_>,
    output: &mut Vec<u8>,
    move_index: &mut u64,
) -> io::Result<()> {
    if u64::from_le_bytes(read_bytes(games)?) != *move_index {
        return Err(damaged());
    }
    let moves = u64::from_le_bytes(read_bytes(games)?);
    *move_index = move_index.checked_add(moves).ok_or_else(damaged)?;
    let [result, flags] = read_bytes(games)?;
    let chess_960 = match (flags & 1 != 0).then(|| read_bytes(starts)).transpose()? {
        None | Some([0]) => 0,
        Some([1]) => CHESS_960,
        Some(_) => return Err(damaged()),
    };
    if result > RESULT || flags > 3 {
        return Err(damaged());
    }
    output.push(
        result
            | if flags & 1 != 0 { START } else { 0 }
            | chess_960
            | if flags & 2 != 0 { ANNOTATED } else { 0 },
    );
    write_number(output, moves);
    if flags & 1 != 0 {
        copy_string(starts, output)?;
    }
    let count = u64::from_le_bytes(read_bytes(tags)?);
    write_number(output, count);
    for _ in 0..count.checked_mul(2).ok_or_else(damaged)? {
        write_number(output, u64::from_le_bytes(read_bytes(tags)?));
    }
    Ok(())
}

fn copy_string(input: &mut Part<'_>, output: &mut Vec<u8>) -> io::Result<()> {
    let length = u64::from_le_bytes(read_bytes(input)?);
    write_number(output, length);
    copy_bytes(input, output, length)
}

fn copy_bytes(input: &mut impl Read, output: &mut Vec<u8>, count: u64) -> io::Result<()> {
    if input.take(count).read_to_end(output)? as u64 != count {
        return Err(damaged());
    }
    Ok(())
}
