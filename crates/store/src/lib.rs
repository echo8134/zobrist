//! Reads, creates and extends game databases. Reads, adds and replaces games in PGN files.
//!
//! # File format, version 1
//!
//! All integers are little-endian. A file starts with the eight bytes `ZOBRIST\0`
//! (the eighth byte is zero) followed by a `u32` version. Exactly one segment follows.
//! The segment starts at byte 12 with its `u64` length, including that length field.
//! Seven parts follow immediately in kind order, without padding.
//!
//! The last 172 bytes of the segment are the part table (168 bytes) and its CRC-32 (4 bytes).
//! Each row below gives the byte range of a field within a 24-byte entry.
//!
//! | Bytes | Field |
//! |---|---|
//! | 0–3 | Part kind (`u32`), numbered 1 through 7 in the order of the game parts below |
//! | 4–11 | Absolute file offset of the first byte, a `u64` |
//! | 12–19 | Number of bytes in the part, a `u64` |
//! | 20–23 | CRC-32 of exactly those bytes, a `u32` |
//!
//! All checksums are IEEE CRC-32. The number of games follows from the length of the games
//! part and its fixed record width.
//!
//! ## Game parts
//!
//! A string is a `u64` byte count followed by that many UTF-8 bytes. All indexes count from zero.
//!
//! | Part | Fields in file order |
//! | --- | --- |
//! | Games | One 18-byte record per game. Bytes 0–7 give its first move index, 8–15 its main-line move count, 16 its result (0 unknown, 1 White wins, 2 Black wins, 3 draw), and 17 its flags (bit 0 start position, bit 1 annotations). |
//! | Moves | One `u16` per main-line move. Bits 0–5 give the start square and 6–11 the target square (a1 = 0, h1 = 7, h8 = 63). Bits 12–15 give the promotion (0 none, 2 knight, 3 bishop, 4 rook, 5 queen). Castling targets the rook's square. The whole word `0xffff` is a null move. |
//! | Start positions | For each game with flag bit 0 set, one byte for the castling mode (0 standard, 1 Chess960), then a FEN string including en passant and both clocks. Other games use the standard opening position. |
//! | Tag names | Strings in order of first appearance. A name's index in this part is its ID. |
//! | Tag values | Strings in order of first appearance. A value's index in this part is its ID. |
//! | Tags | For each game, a `u64` tag count followed by that many (`u64` name ID, `u64` value ID) pairs in tag order. |
//! | Annotations | For each game with flag bit 1 set, a sequence of the instructions below ending with byte 0. |
//!
//! Each annotation instruction starts with one byte. Operands follow immediately.
//!
//! | Byte | Instruction |
//! | --- | --- |
//! | 0 | End game. |
//! | 1 | Play the next move from this game's main line in Moves. |
//! | 2 | Play the following `u16` move inside a variation, encoded as in Moves. |
//! | 3 | Begin a variation of the preceding move. |
//! | 4 | End the current variation. |
//! | 5 | Add the following string as a comment. |
//! | 6 | Add the following `u8` annotation symbol to the preceding move. |
//!
//! # File format, version 2
//!
//! A large version 1 file becomes a version 2 file when a game is added to it. The games that it
//! has stay where they are. The seven parts of the added games follow the old end of the file,
//! again without padding, as another segment. Each part of the collection consists of that part of
//! all segments, one after the other. All indexes count from the start of the first segment. A tag
//! value may occur again in a later segment, with an ID of its own.
//!
//! The `u64` at byte 12 says where the collection ends, counted from byte 12. Bytes after that end
//! belong to an append that did not finish, and readers ignore them, in version 1 too. Bytes
//! before it never change.
//! The collection ends with a table of its segments in file order, 92 bytes each, and 28 bytes
//! that close it. Other bytes between the segments are superseded.
//!
//! | Bytes of a segment's entry | Field |
//! |---|---|
//! | 0–7 | Absolute file offset of its first part, a `u64` |
//! | 8–91 | For each part its number of bytes, a `u64`, and their CRC-32, a `u32` |
//!
//! | Closing bytes | Field |
//! |---|---|
//! | 0–7 | Number of tag values in all segments, a `u64` |
//! | 8–15 | Number of segments, a `u64` |
//! | 16–23 | Where the collection ends, as an absolute file offset, a `u64` |
//! | 24–27 | CRC-32 of the table and the 24 bytes before this field, a `u32` |
//!
//! An append writes its segment and the new table after the end and syncs them. Then it replaces
//! bytes 8 to 19, the version and the end, in one write. They lie in one disk sector, so after a
//! crash the file has either the old games or also the new one. An append that finds small
//! segments at the end writes their games again in its own segment, which keeps the table short.

mod codec;
mod compose;
mod import;
mod in_place;
mod index_file;
mod pending_write;
mod pgn_file;
mod pgn_history;
mod positions;
mod query;
mod reference;
mod shared_games;

pub use import::{
    ImportError, PgnReport, build_reference, import_pgn, import_pgn_export_for_task,
    import_pgn_for_task, problem_line, read_pgn_entries, zip_pgns,
};
pub use index_file::position_index_path;
pub use pending_write::PendingWrite;
pub use pgn_file::{
    PgnBatch, PgnGameRow, PgnWriteConflict, add_pgn_game, add_pgn_games, list_pgn_games,
    read_pgn_game, replace_pgn_game,
};

pub use pgn_history::{
    PgnHistory, PgnState, PgnStateDetails, delete_pgn_game, pgn_states, prepare_pgn_restore,
    restore_pgn_state,
};

pub use compose::{
    AddedGames, AppendedGame, append_database_game, append_database_game_excluding,
    compose_collection,
};
pub use query::{
    ComparisonGame, ComparisonMove, DatabaseMove, GameColumn, GameList, GameQuery,
    PositionComparison, PositionMatches, pgn_year,
};
pub use reference::ReferenceCount;

use std::error::Error;
use std::fmt;
use std::fs::{self, DirBuilder, File};
use std::io::{self, BufReader, BufWriter, Read, Seek, SeekFrom, Write};
use std::iter;
use std::path::{Path, PathBuf};
use std::process;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, Once, OnceLock, PoisonError};

use crc32fast::Hasher;
use zobrist_core::game::Game;

const MAGIC: &[u8; 8] = b"ZOBRIST\0";
const VERSION: u32 = 1;
/// A file to which games were added in place.
const GROWN_VERSION: u32 = 2;
const FILE_HEADER: u64 = 12;
const FIRST_PART: u64 = FILE_HEADER + 8;
const PARTS: usize = 7;
const TABLE_BYTES: usize = PARTS * 24;
const SEGMENT_ENTRY: u64 = 8 + PARTS as u64 * 12;
const CLOSING_BYTES: u64 = 28;
const POSITION_STRIDE: u64 = 8;
const COPY_BUFFER: usize = 128 * 1024;
static NEXT_DIRECTORY: AtomicU64 = AtomicU64::new(0);

/// Why a database could not be opened or a stored game could not be read.
#[derive(Debug)]
pub enum OpenError {
    /// Reading the file failed.
    Read(io::Error),
    /// The file does not identify itself as a zobrist database.
    NotDatabase,
    /// The header names another format version.
    Version {
        /// The version in the file.
        found: u32,
        /// The version this reader supports.
        expected: u32,
    },
    /// A length, checksum, or game record is invalid.
    Damaged,
}

impl fmt::Display for OpenError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Read(error) => error.fmt(formatter),
            Self::NotDatabase => formatter.write_str("not a zobrist database"),
            Self::Version { found, expected } => {
                write!(formatter, "database version {found}, expected {expected}")
            }
            Self::Damaged => formatter.write_str("damaged zobrist database"),
        }
    }
}

impl Error for OpenError {
    fn source(&self) -> Option<&(dyn Error + 'static)> {
        match self {
            Self::Read(error) => Some(error),
            Self::NotDatabase | Self::Version { .. } | Self::Damaged => None,
        }
    }
}

impl From<io::Error> for OpenError {
    fn from(error: io::Error) -> Self {
        if matches!(
            error.kind(),
            io::ErrorKind::InvalidData | io::ErrorKind::UnexpectedEof
        ) {
            Self::Damaged
        } else {
            Self::Read(error)
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct Part {
    length: u64,
    checksum: u32,
}

impl Part {
    /// Adds the bytes that follow this part.
    fn extend(&mut self, added: Self) {
        let mut checksum = Hasher::new_with_initial_len(self.checksum, self.length);
        checksum.combine(&Hasher::new_with_initial_len(added.checksum, added.length));
        self.length += added.length;
        self.checksum = checksum.finalize();
    }
}

/// Seven parts that lie back to back in the file.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Segment {
    offset: u64,
    parts: [Part; PARTS],
}

impl Segment {
    fn length(&self) -> u64 {
        self.parts.iter().map(|part| part.length).sum()
    }

    /// Where a part of this segment starts and ends in the file.
    fn range(&self, part: usize) -> (u64, u64) {
        let before: u64 = self.parts[..part].iter().map(|part| part.length).sum();
        let start = self.offset + before;
        (start, start + self.parts[part].length)
    }
}

#[derive(Debug, Default)]
struct Indexes {
    #[cfg(not(unix))]
    cursor: Mutex<()>,
    position_pages: query::PositionPages,
    #[cfg(test)]
    bytes_read: AtomicU64,
    dictionary: OnceLock<codec::Dictionary>,
    pages: OnceLock<Vec<codec::Location>>,
    games: Mutex<Vec<codec::Location>>,
    main_lines: OnceLock<Vec<codec::Location>>,
    shared_games: Mutex<Option<Arc<shared_games::SharedGames>>>,
}

/// An open database whose header, part table and part checksums have been verified.
/// Clones share the open file and its in-memory indexes, with independent read cursors.
#[derive(Clone, Debug)]
pub struct Database {
    file: Arc<File>,
    segments: Arc<[Segment]>,
    /// The parts of all segments together.
    parts: [Part; PARTS],
    /// Where the collection ends in the file.
    end: u64,
    /// The number of tag values, if the file says it.
    values: Option<u64>,
    indexes: Arc<Indexes>,
    positions: Arc<positions::PositionIndex>,
    index: Option<Arc<index_file::IndexFile>>,
}

impl Database {
    /// Opens a database and verifies every part before returning.
    pub fn open(path: &Path) -> Result<Self, OpenError> {
        Self::from_file(File::open(path).map_err(OpenError::Read)?)
    }

    /// Verify and read the same handle for which the caller obtained a file identity.
    pub fn from_file(file: File) -> Result<Self, OpenError> {
        let database = Self::unverified(file)?;
        database.verify(&database.segments)?;
        Ok(database)
    }

    /// Opens the collection again after its file changed, without its indexes.
    /// If games were only added in place, just the segments that this snapshot lacks are verified.
    pub fn reopen(&self, file: File) -> Result<Self, OpenError> {
        let database = Self::unverified(file)?;
        let mut unknown = database.segments.to_vec();
        if database.end > self.end && database.file_identity()? == self.file_identity()? {
            unknown.retain(|segment| !self.segments.contains(segment));
        }
        database.verify(&unknown)?;
        Ok(database)
    }

    /// Reads where the parts lie. The checksums of the parts are still to be compared.
    fn unverified(mut file: File) -> Result<Self, OpenError> {
        file.rewind()?;

        match read_bytes(&mut file) {
            Ok(bytes) if &bytes == MAGIC => {}
            Ok(_) => return Err(OpenError::NotDatabase),
            Err(error) if error.kind() == io::ErrorKind::UnexpectedEof => {
                return Err(OpenError::NotDatabase);
            }
            Err(error) => return Err(OpenError::Read(error)),
        }
        // An append in place changes both fields in one write, so read them in one too.
        let fields = read_bytes::<12>(&mut file)?;
        let mut fields = fields.as_slice();
        let version = u32::from_le_bytes(read_bytes(&mut fields)?);
        if version != VERSION && version != GROWN_VERSION {
            return Err(OpenError::Version {
                found: version,
                expected: GROWN_VERSION,
            });
        }
        let length = file.metadata()?.len();
        let end = u64::from_le_bytes(read_bytes(&mut fields)?)
            .checked_add(FILE_HEADER)
            .ok_or(OpenError::Damaged)?;
        if end > length {
            return Err(OpenError::Damaged);
        }
        if version == GROWN_VERSION {
            return Self::grown(file, end);
        }
        let table_offset = end
            .checked_sub(TABLE_BYTES as u64 + 4)
            .filter(|offset| *offset >= FIRST_PART)
            .ok_or(OpenError::Damaged)?;
        file.seek(SeekFrom::Start(table_offset))?;
        let table = read_bytes::<TABLE_BYTES>(&mut file)?;
        if crc32fast::hash(&table) != u32::from_le_bytes(read_bytes(&mut file)?) {
            return Err(OpenError::Damaged);
        }

        let mut parts = [Part::default(); PARTS];
        let mut entries = table.as_slice();
        let mut next = FIRST_PART;
        for (kind, part) in (1_u32..).zip(&mut parts) {
            let stored_kind = u32::from_le_bytes(read_bytes(&mut entries)?);
            let offset = u64::from_le_bytes(read_bytes(&mut entries)?);
            let length = u64::from_le_bytes(read_bytes(&mut entries)?);
            let checksum = u32::from_le_bytes(read_bytes(&mut entries)?);
            if stored_kind != kind || offset != next || length > table_offset - next {
                return Err(OpenError::Damaged);
            }
            *part = Part { length, checksum };
            next += length;
        }
        if next != table_offset || !parts[0].length.is_multiple_of(codec::GAME_WIDTH) {
            return Err(OpenError::Damaged);
        }
        let segment = Segment {
            offset: FIRST_PART,
            parts,
        };
        Ok(Self::with_segments(file, vec![segment], end, None))
    }

    /// Reads the segment table of a version 2 collection that ends here.
    fn grown(mut file: File, end: u64) -> Result<Self, OpenError> {
        let closing = end
            .checked_sub(CLOSING_BYTES)
            .filter(|offset| *offset >= FIRST_PART)
            .ok_or(OpenError::Damaged)?;
        file.seek(SeekFrom::Start(closing + 8))?;
        let count = u64::from_le_bytes(read_bytes(&mut file)?);
        let table_offset = count
            .checked_mul(SEGMENT_ENTRY)
            .and_then(|length| closing.checked_sub(length))
            .filter(|offset| count > 0 && *offset >= FIRST_PART)
            .ok_or(OpenError::Damaged)?;
        file.seek(SeekFrom::Start(table_offset))?;
        let mut table = Vec::new();
        (&file)
            .take(end - 4 - table_offset)
            .read_to_end(&mut table)?;
        if crc32fast::hash(&table) != u32::from_le_bytes(read_bytes(&mut file)?) {
            return Err(OpenError::Damaged);
        }

        let mut entries = table.as_slice();
        let mut segments = Vec::new();
        let mut next = FIRST_PART;
        for _ in 0..count {
            let offset = u64::from_le_bytes(read_bytes(&mut entries)?);
            if offset < next || offset > table_offset {
                return Err(OpenError::Damaged);
            }
            next = offset;
            let mut parts = [Part::default(); PARTS];
            for part in &mut parts {
                part.length = u64::from_le_bytes(read_bytes(&mut entries)?);
                part.checksum = u32::from_le_bytes(read_bytes(&mut entries)?);
                if part.length > table_offset - next {
                    return Err(OpenError::Damaged);
                }
                next += part.length;
            }
            if !parts[0].length.is_multiple_of(codec::GAME_WIDTH) {
                return Err(OpenError::Damaged);
            }
            segments.push(Segment { offset, parts });
        }
        let values = u64::from_le_bytes(read_bytes(&mut entries)?);
        let [_, stored_end] = [read_bytes(&mut entries)?, read_bytes(&mut entries)?];
        let database = Self::with_segments(file, segments, end, Some(values));
        // Every string starts with eight bytes for its length.
        if u64::from_le_bytes(stored_end) != end || values > database.parts[4].length / 8 {
            return Err(OpenError::Damaged);
        }
        Ok(database)
    }

    fn with_segments(file: File, segments: Vec<Segment>, end: u64, values: Option<u64>) -> Self {
        let mut parts = [Part::default(); PARTS];
        for segment in &segments {
            for (part, added) in parts.iter_mut().zip(segment.parts) {
                part.extend(added);
            }
        }
        Self {
            file: Arc::new(file),
            segments: segments.into(),
            parts,
            end,
            values,
            indexes: Arc::default(),
            positions: Arc::default(),
            index: None,
        }
    }

    /// Reads every part of these segments on several cores and compares its checksum with the
    /// stored one.
    fn verify(&self, segments: &[Segment]) -> Result<(), OpenError> {
        const PIECE: u64 = 8 * 1024 * 1024;
        let stored: Vec<_> = segments
            .iter()
            .flat_map(|segment| (0..PARTS).map(move |part| (segment, part)))
            .collect();
        let mut pieces = Vec::new();
        for (number, (segment, part)) in stored.iter().enumerate() {
            let length = segment.parts[*part].length;
            pieces.extend((0..length.div_ceil(PIECE)).map(|piece| (number, piece * PIECE)));
        }
        let mut measured = vec![Part::default(); stored.len()];
        index_file::in_order(
            pieces.len(),
            |job| {
                let (number, skip) = pieces[job];
                let (segment, part) = stored[number];
                let (start, end) = segment.range(part);
                let source = self.range_reader(start + skip, end.min(start + skip + PIECE));
                let (length, checksum) = copy_with_checksum(source, io::sink())?;
                Ok((number, Part { length, checksum }))
            },
            |(number, piece)| {
                measured[number].extend(piece);
                Ok(())
            },
        )?;
        let intact = stored
            .iter()
            .zip(measured)
            .all(|((segment, part), measured)| segment.parts[*part] == measured);
        intact.then_some(()).ok_or(OpenError::Damaged)
    }

    /// The number of games in the collection.
    #[must_use]
    pub fn game_count(&self) -> u64 {
        self.parts[0].length / codec::GAME_WIDTH
    }

    /// Reads games in stored order. Each call starts again at the first game.
    /// The iterator stops after the first read or decoding error.
    pub fn games(
        &mut self,
    ) -> Result<impl Iterator<Item = Result<Game, OpenError>> + '_, OpenError> {
        self.games_from(0, codec::Location::default())
    }

    fn games_from(
        &self,
        number: u64,
        location: codec::Location,
    ) -> Result<impl Iterator<Item = Result<Game, OpenError>> + '_, OpenError> {
        let mut decoder = codec::Decoder::new(self, number, location)?;
        let mut finished = false;
        Ok(iter::from_fn(move || {
            if finished {
                return None;
            }
            let next = decoder.next_game();
            finished = !matches!(next, Ok(Some(_)));
            next.map_err(OpenError::from).transpose()
        }))
    }

    fn decoder(&self) -> Result<codec::Decoder<'_>, OpenError> {
        Ok(codec::Decoder::new(self, 0, codec::Location::default())?)
    }

    /// A decoder at a game shortly before this one, and the number of the game it reads next.
    /// None until the start of that game is known.
    fn decoder_before(&self, number: u64) -> Result<Option<(u64, codec::Decoder<'_>)>, OpenError> {
        let (start, location) = if let Some(blocks) = self.indexes.main_lines.get() {
            let block =
                usize::try_from(number / POSITION_STRIDE).map_err(|_| OpenError::Damaged)?;
            let location = *blocks.get(block).ok_or(OpenError::Damaged)?;
            (number - number % POSITION_STRIDE, location)
        } else if let Some(Ok(near)) = self.index.as_ref().map(|index| index.near(number)) {
            near
        } else {
            return Ok(None);
        };
        let decoder = codec::Decoder::for_few_games(self, start, location)?;
        Ok(Some((start, decoder)))
    }

    fn reader(&self, part: usize, skip: u64) -> io::Result<BufReader<PartReader<'_>>> {
        self.part_reader(part, skip).map(BufReader::new)
    }

    fn part_reader(&self, part: usize, mut skip: u64) -> io::Result<PartReader<'_>> {
        let mut reader = PartReader {
            part,
            position: skip,
            later: &self.segments,
            ..self.range_reader(0, 0)
        };
        while reader.next_segment() {
            let length = reader.end - reader.next;
            if skip < length {
                reader.next += skip;
                return Ok(reader);
            }
            skip -= length;
            reader.next = reader.end;
        }
        if skip > 0 {
            return Err(io::ErrorKind::InvalidData.into());
        }
        Ok(reader)
    }

    /// Reads these bytes of the file, whatever part they belong to.
    fn range_reader(&self, next: u64, end: u64) -> PartReader<'_> {
        PartReader {
            #[cfg(test)]
            bytes_read: &self.indexes.bytes_read,
            #[cfg(not(unix))]
            cursor: &self.indexes.cursor,
            file: &self.file,
            part: 0,
            position: 0,
            next,
            end,
            later: &[],
        }
    }
}

struct PartReader<'file> {
    #[cfg(test)]
    bytes_read: &'file AtomicU64,
    #[cfg(not(unix))]
    cursor: &'file Mutex<()>,
    file: &'file File,
    part: usize,
    /// The bytes of the part before the next one.
    position: u64,
    /// The bytes still to be read from the current segment.
    next: u64,
    end: u64,
    later: &'file [Segment],
}

impl PartReader<'_> {
    /// Goes on to this part of the next segment, if there is one.
    fn next_segment(&mut self) -> bool {
        let Some((segment, later)) = self.later.split_first() else {
            return false;
        };
        (self.next, self.end) = segment.range(self.part);
        self.later = later;
        true
    }
}

impl PartReader<'_> {
    /// Reads the next bytes. A stored length can be wrong, so this sets memory aside only for
    /// bytes that are there.
    fn read_vec(mut self, length: u64) -> io::Result<Vec<u8>> {
        if length > self.end - self.next {
            return Err(io::ErrorKind::InvalidData.into());
        }
        let length = usize::try_from(length).map_err(|_| io::ErrorKind::InvalidData)?;
        let mut bytes = vec![0; length];
        self.read_exact(&mut bytes)?;
        Ok(bytes)
    }
}

impl Read for PartReader<'_> {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        while self.next == self.end {
            if !self.next_segment() {
                return Ok(0);
            }
        }
        let remaining = usize::try_from(self.end - self.next).unwrap_or(usize::MAX);
        let limit = remaining.min(buffer.len());
        if limit == 0 {
            return Ok(0);
        }
        #[cfg(not(unix))]
        let count = {
            let _guard = self
                .cursor
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let mut file = self.file;
            file.seek(SeekFrom::Start(self.next))?;
            file.read(&mut buffer[..limit])?
        };
        #[cfg(unix)]
        let count =
            std::os::unix::fs::FileExt::read_at(self.file, &mut buffer[..limit], self.next)?;
        #[cfg(test)]
        self.bytes_read.fetch_add(count as u64, Ordering::Relaxed);
        self.next += count as u64;
        self.position += count as u64;
        Ok(count)
    }
}

fn read_bytes<const N: usize>(source: &mut impl Read) -> io::Result<[u8; N]> {
    let mut bytes = [0; N];
    source.read_exact(&mut bytes)?;
    Ok(bytes)
}

fn copy_with_checksum(mut source: impl Read, mut target: impl Write) -> io::Result<(u64, u32)> {
    let mut checksum = Hasher::new();
    let mut length = 0;
    let mut buffer = [0; 8192];
    loop {
        let count = match source.read(&mut buffer) {
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            result => result?,
        };
        if count == 0 {
            return Ok((length, checksum.finalize()));
        }
        target.write_all(&buffer[..count])?;
        checksum.update(&buffer[..count]);
        length += count as u64;
    }
}

/// A folder for unfinished files, with the lock that says its program still runs.
struct StagingDirectory(PathBuf, Once, Mutex<Option<File>>);

impl StagingDirectory {
    fn beside(target: &Path) -> io::Result<Self> {
        let name = target.file_name().ok_or(io::ErrorKind::InvalidInput)?;
        let parent = target.parent().ok_or(io::ErrorKind::InvalidInput)?;
        let directory = DirBuilder::new();
        #[cfg(unix)]
        let directory = {
            use std::os::unix::fs::DirBuilderExt as _;
            let mut directory = directory;
            directory.mode(0o700);
            directory
        };
        loop {
            let number = NEXT_DIRECTORY.fetch_add(1, Ordering::Relaxed);
            let temporary = format!(".zobrist-{}-{number}", process::id());
            if name.eq_ignore_ascii_case(temporary.as_str()) {
                continue;
            }
            let path = parent.join(temporary);
            match directory.create(&path) {
                Ok(()) => return Ok(Self(path, Once::new(), Mutex::default())),
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
                Err(error) => return Err(error),
            }
        }
    }

    /// Tells other programs that this folder is in use until it is removed. Without support for
    /// locks it stays unmarked, and nobody else removes it.
    fn claim(&self) {
        let unlocked = self.0.join("new-lock");
        // Nobody may see the lock file before it is locked.
        if let Ok(lock) = File::create_new(&unlocked)
            && lock.try_lock().is_ok()
            && fs::rename(unlocked, self.0.join("lock")).is_ok()
        {
            *self.2.lock().unwrap_or_else(PoisonError::into_inner) = Some(lock);
        }
    }

    /// Removes the folders beside the target whose programs were killed before they finished.
    fn sweep(target: &Path) {
        let entries = target.parent().and_then(|parent| fs::read_dir(parent).ok());
        for entry in entries.into_iter().flatten().flatten() {
            let name = entry.file_name();
            let numbers = name
                .to_str()
                .and_then(|name| name.strip_prefix(".zobrist-")?.split_once('-'));
            if let Some((process, number)) = numbers
                && process.parse::<u32>().is_ok()
                && number.parse::<u64>().is_ok()
                // Network folders lock only files that are open for writing.
                && let Ok(lock) = File::options().write(true).open(entry.path().join("lock"))
                && lock.try_lock().is_ok()
            {
                drop(lock);
                fs::remove_dir_all(entry.path()).ok();
            }
        }
    }

    fn remove(&self) {
        self.1.call_once(|| {
            // Windows removes no folder with an open file in it.
            drop(self.2.lock().unwrap_or_else(PoisonError::into_inner).take());
            fs::remove_dir_all(&self.0).ok();
        });
    }
}

impl Drop for StagingDirectory {
    fn drop(&mut self) {
        self.remove();
    }
}

/// Accepts one game at a time. Finishing the writer publishes the complete database.
pub struct DatabaseWriter {
    target: PathBuf,
    /// The collection whose parts come before those of the added games.
    earlier: Option<Database>,
    parts: [BufWriter<File>; PARTS],
    staging: Arc<StagingDirectory>,
    encoder: Option<codec::Encoder>,
}

impl DatabaseWriter {
    /// Starts a database in the target's directory. An existing target is refused.
    pub fn create(target: &Path) -> io::Result<Self> {
        Self::create_for_task(target, &PendingWrite::default())
    }

    fn create_for_task(target: &Path, task: &PendingWrite) -> io::Result<Self> {
        let target = std::path::absolute(target)?;
        match fs::symlink_metadata(&target) {
            Ok(_) => return Err(io::ErrorKind::AlreadyExists.into()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
        Self::stage(&target, task)
    }

    fn stage(target: &Path, task: &PendingWrite) -> io::Result<Self> {
        task.stage(target, |staging| {
            let create = |name: &str| File::create_new(staging.0.join(name)).map(BufWriter::new);
            let parts = [
                create("games")?,
                create("moves")?,
                create("starts")?,
                create("names")?,
                create("values")?,
                create("tags")?,
                create("annotations")?,
            ];
            Ok(Self {
                target: target.to_owned(),
                earlier: None,
                parts,
                staging,
                encoder: Some(codec::Encoder::default()),
            })
        })
    }

    /// Starts a database with the unchanged games of another one. The writer looks up only the
    /// tag names and values that the added games `need`.
    fn stage_after(
        earlier: Database,
        target: &Path,
        task: &PendingWrite,
        need: impl Fn(&str) -> bool,
    ) -> io::Result<Self> {
        let encoder = codec::Encoder::after(&earlier, need)?;
        Ok(Self {
            earlier: Some(earlier),
            encoder: Some(encoder),
            ..Self::stage(target, task)?
        })
    }

    /// Adds one game. After a write error the writer can only be discarded.
    pub fn push(&mut self, game: &Game) -> io::Result<()> {
        let encoder = self.encoder.as_mut().ok_or_else(failed_push)?;
        let result = encoder.push(game, &mut self.parts);
        if result.is_err() {
            self.encoder = None;
        }
        result
    }

    /// Syncs the segment, publishes it without replacing any file, and syncs the directory.
    pub fn finish(self) -> io::Result<()> {
        self.finish_for_task(&PendingWrite::default(), || ())
    }

    fn prepare_segment(&mut self, task: &PendingWrite) -> io::Result<PathBuf> {
        self.encoder.take().ok_or_else(failed_push)?;
        let path = self.staging.0.join("database");
        let file = task.prepare(|_| File::create_new(&path))?;
        let mut file = BufWriter::with_capacity(COPY_BUFFER, file);
        file.write_all(MAGIC)?;
        file.write_all(&VERSION.to_le_bytes())?;
        file.write_all(&0_u64.to_le_bytes())?;
        let mut table = Vec::with_capacity(TABLE_BYTES);
        let mut next = FIRST_PART;
        for ((kind, number), part) in (1_u32..).zip(0..).zip(&mut self.parts) {
            let mut length = 0;
            let mut checksum = Hasher::new();
            if let Some(earlier) = &self.earlier {
                task.check()?;
                // Opening the new file measures these bytes again, which proves the copy.
                length = io::copy(&mut earlier.part_reader(number, 0)?, &mut file)?;
                let stored = earlier.parts[number];
                checksum = Hasher::new_with_initial_len(stored.checksum, stored.length);
            }
            part.flush()?;
            let source = part.get_mut();
            source.rewind()?;
            let (added, added_checksum) = copy_with_checksum(source, &mut file)?;
            checksum.combine(&Hasher::new_with_initial_len(added_checksum, added));
            length += added;
            table.extend_from_slice(&kind.to_le_bytes());
            table.extend_from_slice(&next.to_le_bytes());
            table.extend_from_slice(&length.to_le_bytes());
            table.extend_from_slice(&checksum.finalize().to_le_bytes());
            next += length;
        }
        file.write_all(&table)?;
        file.write_all(&crc32fast::hash(&table).to_le_bytes())?;
        let segment_length = next + TABLE_BYTES as u64 + 4 - FILE_HEADER;
        file.seek(SeekFrom::Start(FILE_HEADER))?;
        file.write_all(&segment_length.to_le_bytes())?;
        file.flush()?;
        file.get_ref().sync_all()?;
        Ok(path)
    }

    fn finish_for_task<T>(
        mut self,
        task: &PendingWrite,
        before_publication: impl FnOnce() -> T,
    ) -> io::Result<T> {
        let path = self.prepare_segment(task)?;
        let parent = self.staging.0.parent().ok_or(io::ErrorKind::InvalidInput)?;
        let directory = open_directory(parent)?;
        task.check()?;
        let prepared = before_publication();
        task.begin_publication()?;
        fs::hard_link(path, &self.target)?;
        drop(self);
        directory.sync_all()?;
        Ok(prepared)
    }
}

fn open_directory(path: &Path) -> io::Result<File> {
    let mut options = File::options();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt as _;
        // Opening a directory requires FILE_FLAG_BACKUP_SEMANTICS.
        options.write(true).custom_flags(0x0200_0000);
    }
    options.open(path)
}

fn failed_push() -> io::Error {
    io::Error::other("a previous write to this database failed")
}
