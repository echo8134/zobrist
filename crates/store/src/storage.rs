//! The bytes of a collection file: its header, its states and the checked blocks of its segments.

use std::fs::File;
use std::io::{self, BufRead, Read};
use std::sync::Arc;
#[cfg(test)]
use std::sync::atomic::{AtomicU64, Ordering};

use crate::codec::damaged;
use crate::{MAGIC, OpenError, VERSION, index_file, packing, read_bytes};

pub(super) const PARTS: usize = 5;
pub(super) const GAMES: usize = 0;
pub(super) const MOVES: usize = 1;
pub(super) const ANNOTATIONS: usize = 2;
pub(super) const NAMES: usize = 3;
pub(super) const VALUES: usize = 4;

/// Magic, version and the place of the newest state.
pub(super) const HEADER: u64 = 28;
/// Where the header names the newest state.
pub(super) const NEWEST: u64 = 12;
/// The bytes of a segment that are packed together and share a checksum.
pub(super) const BLOCK: usize = 16 * 1024;
const SEGMENT_ENTRY: u64 = 68;
/// In versions 2 and 3, which did not pack the blocks.
const UNPACKED_SEGMENT_ENTRY: u64 = 60;
const INDEX_ENTRY: u64 = 16;
const STATE_START: usize = 44;

/// An open file. Its size is that of the time when it was opened or last written.
#[derive(Debug)]
pub(super) struct Source {
    pub file: File,
    /// Counts a packed block with all its bytes.
    #[cfg(test)]
    pub bytes_read: AtomicU64,
}

impl Source {
    pub(super) fn new(file: File) -> Self {
        Self {
            file,
            #[cfg(test)]
            bytes_read: AtomicU64::default(),
        }
    }

    pub(super) fn read(&self, buffer: &mut [u8], offset: u64) -> io::Result<()> {
        #[cfg(test)]
        self.bytes_read
            .fetch_add(buffer.len() as u64, Ordering::Relaxed);
        #[cfg(unix)]
        return std::os::unix::fs::FileExt::read_exact_at(&self.file, buffer, offset);
        #[cfg(windows)]
        {
            let (mut buffer, mut offset) = (buffer, offset);
            while !buffer.is_empty() {
                match std::os::windows::fs::FileExt::seek_read(&self.file, buffer, offset) {
                    Ok(0) => return Err(io::ErrorKind::UnexpectedEof.into()),
                    Ok(count) => {
                        buffer = &mut buffer[count..];
                        offset += count as u64;
                    }
                    Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
                    Err(error) => return Err(error),
                }
            }
            Ok(())
        }
    }

    pub(super) fn write(&self, bytes: &[u8], offset: u64) -> io::Result<()> {
        #[cfg(unix)]
        return std::os::unix::fs::FileExt::write_all_at(&self.file, bytes, offset);
        #[cfg(windows)]
        {
            let (mut bytes, mut offset) = (bytes, offset);
            while !bytes.is_empty() {
                match std::os::windows::fs::FileExt::seek_write(&self.file, bytes, offset) {
                    Ok(0) => return Err(io::ErrorKind::WriteZero.into()),
                    Ok(count) => {
                        bytes = &bytes[count..];
                        offset += count as u64;
                    }
                    Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
                    Err(error) => return Err(error),
                }
            }
            Ok(())
        }
    }
}

/// Where a state lies in the file, as the header names it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) struct Place {
    pub offset: u64,
    pub length: u32,
    pub checksum: u32,
}

impl Place {
    /// Reads the header of a collection with this format version.
    pub(super) fn newest(source: &Source, version: u32) -> Result<Self, OpenError> {
        let mut magic = [0; MAGIC.len()];
        match source.read(&mut magic, 0) {
            Ok(()) if &magic == MAGIC => {}
            Ok(()) => return Err(OpenError::NotDatabase),
            Err(error) if error.kind() == io::ErrorKind::UnexpectedEof => {
                return Err(OpenError::NotDatabase);
            }
            Err(error) => return Err(OpenError::Read(error)),
        }
        let mut found = [0; 4];
        source.read(&mut found, MAGIC.len() as u64)?;
        let found = u32::from_le_bytes(found);
        if found != version {
            return Err(OpenError::Version {
                found,
                expected: VERSION,
            });
        }
        let mut place = [0; 16];
        source.read(&mut place, NEWEST)?;
        let mut place = place.as_slice();
        Ok(Self {
            offset: u64::from_le_bytes(read_bytes(&mut place)?),
            length: u32::from_le_bytes(read_bytes(&mut place)?),
            checksum: u32::from_le_bytes(read_bytes(&mut place)?),
        })
    }

    pub(super) fn bytes(self) -> [u8; 16] {
        let mut bytes = [0; 16];
        bytes[..8].copy_from_slice(&self.offset.to_le_bytes());
        bytes[8..12].copy_from_slice(&self.length.to_le_bytes());
        bytes[12..].copy_from_slice(&self.checksum.to_le_bytes());
        bytes
    }

    pub(super) fn end(self) -> u64 {
        self.offset + u64::from(self.length)
    }
}

/// Five parts that lie back to back in packed blocks, followed by the table of these blocks.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) struct Segment {
    pub offset: u64,
    pub games: u64,
    pub lengths: [u64; PARTS],
    /// The bytes that the packed blocks take.
    pub packed: u64,
    /// The checksum of the table.
    pub checksum: u32,
}

impl Segment {
    pub(super) fn length(&self) -> u64 {
        self.lengths.iter().sum()
    }

    /// The bytes in the file, with the table.
    pub(super) fn stored(&self) -> u64 {
        self.packed + self.length().div_ceil(BLOCK as u64) * 8
    }

    /// Where a part starts in this segment.
    fn start(&self, part: usize) -> u64 {
        self.lengths[..part].iter().sum()
    }
}

/// Where the blocks of a segment lie, and their checksums.
#[derive(Clone, Debug, Default)]
pub(super) struct Blocks {
    /// Where each block ends, counted from the start of the segment.
    ends: Vec<u32>,
    checksums: Vec<u32>,
    /// Whether the segment has an earlier format version, which did not pack its blocks.
    unpacked: bool,
}

impl Blocks {
    /// Adds the checksum of the next block as the file holds it.
    pub(super) fn add(&mut self, block: &[u8]) -> io::Result<()> {
        let end = u64::from(self.end()) + block.len() as u64;
        self.ends
            .push(u32::try_from(end).map_err(io::Error::other)?);
        self.checksums.push(crc32fast::hash(block));
        Ok(())
    }

    /// The bytes that all blocks take.
    pub(super) fn end(&self) -> u32 {
        self.ends.last().copied().unwrap_or_default()
    }

    fn count(&self) -> usize {
        self.checksums.len()
    }

    /// The table that follows the blocks.
    pub(super) fn table(&self) -> Vec<u8> {
        let numbers = self.ends.iter().chain(&self.checksums);
        numbers.flat_map(|number| number.to_le_bytes()).collect()
    }

    fn from_table(table: &[u8]) -> Self {
        let mut ends = numbers(table);
        let checksums = ends.split_off(ends.len() / 2);
        Self {
            ends,
            checksums,
            unpacked: false,
        }
    }

    /// The blocks of a segment of version 2 or 3, which are all full except for the last one.
    fn from_checksums(checksums: &[u8], length: u64) -> io::Result<Self> {
        let checksums = numbers(checksums);
        let ends = (1..=checksums.len() as u64).map(|block| length.min(block * BLOCK as u64));
        Ok(Self {
            ends: ends
                .map(|end| u32::try_from(end).map_err(|_| damaged()))
                .collect::<io::Result<_>>()?,
            checksums,
            unpacked: true,
        })
    }
}

fn numbers(bytes: &[u8]) -> Vec<u32> {
    let (numbers, _) = bytes.as_chunks();
    let numbers = numbers.iter().map(|bytes| u32::from_le_bytes(*bytes));
    numbers.collect()
}

/// A segment with what is needed to read it.
#[derive(Clone, Debug)]
pub(super) struct StoredSegment {
    pub segment: Segment,
    /// The bytes of each part, and the games, in the segments before this one.
    pub before: [u64; PARTS],
    pub games_before: u64,
    pub blocks: Arc<Blocks>,
}

impl StoredSegment {
    /// Reads and checks the block that holds this byte of the segment.
    fn block(&self, source: &Source, byte: u64, buffer: &mut Vec<u8>) -> io::Result<usize> {
        let block = byte / BLOCK as u64;
        let start = block * BLOCK as u64;
        let length = (self.segment.length() - start).min(BLOCK as u64);
        let number = usize::try_from(block).map_err(|_| damaged())?;
        let length = usize::try_from(length).map_err(|_| damaged())?;
        let ends = &self.blocks.ends;
        let first = number.checked_sub(1).map_or(0, |before| ends[before]);
        // One more byte says how the block is packed.
        let stored = ends[number]
            .checked_sub(first)
            .and_then(|stored| usize::try_from(stored).ok())
            .filter(|stored| *stored <= BLOCK + 1)
            .ok_or_else(damaged)?;
        let mut bytes = vec![0; stored];
        source.read(&mut bytes, self.segment.offset + u64::from(first))?;
        if crc32fast::hash(&bytes) != self.blocks.checksums[number] {
            return Err(damaged());
        }
        if self.blocks.unpacked {
            *buffer = bytes;
        } else {
            packing::unpack(&bytes, length, buffer)?;
            #[cfg(test)]
            source.bytes_read.fetch_add(
                (length + 1).saturating_sub(stored) as u64,
                Ordering::Relaxed,
            );
        }
        if buffer.len() != length {
            return Err(damaged());
        }
        usize::try_from(byte - start).map_err(|_| damaged())
    }
}

/// What a collection held when it was saved.
#[derive(Clone, Debug, Default)]
pub(super) struct State {
    pub previous: u64,
    /// Milliseconds since 1970.
    pub saved: u64,
    pub segments: Vec<StoredSegment>,
    /// The number of tag values.
    pub values: u64,
    /// The file offsets and lengths of the position indexes.
    pub indexes: Vec<(u64, u64)>,
}

/// The part of a state that stays when its games lie elsewhere.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Save {
    pub previous: u64,
    pub saved: u64,
    pub games: u64,
}

impl Save {
    pub(super) const BYTES: usize = 28;

    pub(super) fn bytes(self) -> [u8; Self::BYTES] {
        let mut bytes = [0; Self::BYTES];
        bytes[..8].copy_from_slice(&self.previous.to_le_bytes());
        bytes[8..16].copy_from_slice(&self.saved.to_le_bytes());
        bytes[16..24].copy_from_slice(&self.games.to_le_bytes());
        let checksum = crc32fast::hash(&bytes[..24]);
        bytes[24..].copy_from_slice(&checksum.to_le_bytes());
        bytes
    }

    pub(super) fn read(source: &Source, offset: u64) -> io::Result<Self> {
        let mut bytes = [0; Self::BYTES];
        source.read(&mut bytes, offset)?;
        Self::from_bytes(&mut bytes.as_slice())
    }

    fn from_bytes(input: &mut &[u8]) -> io::Result<Self> {
        let checksum = input.get(..24).map(crc32fast::hash);
        let mut number = || read_bytes(input).map(u64::from_le_bytes);
        let save = Self {
            previous: number()?,
            saved: number()?,
            games: number()?,
        };
        if checksum != Some(u32::from_le_bytes(read_bytes(input)?)) {
            return Err(damaged());
        }
        Ok(save)
    }
}

impl State {
    pub(super) fn games(&self) -> u64 {
        self.segments
            .last()
            .map_or(0, |last| last.games_before + last.segment.games)
    }

    /// The bytes of each part in all segments.
    pub(super) fn lengths(&self) -> [u64; PARTS] {
        self.segments.last().map_or([0; PARTS], |last| {
            std::array::from_fn(|part| last.before[part] + last.segment.lengths[part])
        })
    }

    /// The bytes that the segments and indexes take in the file.
    pub(super) fn held(&self) -> u64 {
        let segments = self.segments.iter().map(|stored| stored.segment.stored());
        let indexes = self.indexes.iter().map(|(_, length)| length);
        segments.sum::<u64>() + indexes.sum::<u64>()
    }

    pub(super) fn add(&mut self, segment: Segment, blocks: Arc<Blocks>) {
        self.segments.push(StoredSegment {
            segment,
            before: self.lengths(),
            games_before: self.games(),
            blocks,
        });
    }

    pub(super) fn read(source: &Source, place: Place) -> Result<Self, OpenError> {
        Self::of_version(VERSION, source, place)
    }

    /// Reads a state of this version, which is at least 2.
    pub(super) fn of_version(
        version: u32,
        source: &Source,
        place: Place,
    ) -> Result<Self, OpenError> {
        let packed = version >= 4;
        let (segment_entry, block_entry) = if packed {
            (SEGMENT_ENTRY, 8)
        } else {
            (UNPACKED_SEGMENT_ENTRY, 4)
        };
        let size = source.file.metadata()?.len();
        let length = usize::try_from(place.length).map_err(|_| OpenError::Damaged)?;
        if place.offset < HEADER
            || place
                .offset
                .checked_add(u64::from(place.length))
                .is_none_or(|end| end > size)
        {
            return Err(OpenError::Damaged);
        }
        let mut bytes = vec![0; length];
        source.read(&mut bytes, place.offset)?;
        if crc32fast::hash(&bytes) != place.checksum || length < STATE_START {
            return Err(OpenError::Damaged);
        }
        let mut input = bytes.as_slice();
        let save = Save::from_bytes(&mut input)?;
        let values = u64::from_le_bytes(read_bytes(&mut input)?);
        let segments = u32::from_le_bytes(read_bytes(&mut input)?);
        let indexes = u32::from_le_bytes(read_bytes(&mut input)?);
        if input.len() as u64
            != u64::from(segments) * segment_entry + u64::from(indexes) * INDEX_ENTRY
        {
            return Err(OpenError::Damaged);
        }
        let mut state = Self {
            previous: save.previous,
            saved: save.saved,
            values,
            ..Self::default()
        };
        let lies_before = |offset: u64, length: Option<u64>| {
            offset >= HEADER
                && length
                    .and_then(|length| offset.checked_add(length))
                    .is_some_and(|end| end <= place.offset)
        };
        for _ in 0..segments {
            let mut number = || read_bytes(&mut input).map(u64::from_le_bytes);
            let mut segment = Segment {
                offset: number()?,
                games: number()?,
                ..Segment::default()
            };
            for length in &mut segment.lengths {
                *length = number()?;
            }
            let length = segment
                .lengths
                .iter()
                .try_fold(0, |sum: u64, length| sum.checked_add(*length));
            let length = length.ok_or(OpenError::Damaged)?;
            segment.packed = if packed {
                u64::from_le_bytes(read_bytes(&mut input)?)
            } else {
                length
            };
            segment.checksum = u32::from_le_bytes(read_bytes(&mut input)?);
            let table_length = length.div_ceil(BLOCK as u64) * block_entry;
            // Checked before memory is set aside for the table. A game takes at least three bytes.
            if !lies_before(segment.offset, segment.packed.checked_add(table_length))
                || segment.games > segment.lengths[GAMES] / 3
            {
                return Err(OpenError::Damaged);
            }
            let table_length = usize::try_from(table_length).map_err(|_| OpenError::Damaged)?;
            let mut table = vec![0; table_length];
            source.read(&mut table, segment.offset + segment.packed)?;
            if crc32fast::hash(&table) != segment.checksum {
                return Err(OpenError::Damaged);
            }
            let blocks = if packed {
                Blocks::from_table(&table)
            } else {
                Blocks::from_checksums(&table, length)?
            };
            if u64::from(blocks.end()) != segment.packed {
                return Err(OpenError::Damaged);
            }
            state.add(segment, Arc::new(blocks));
        }
        for _ in 0..indexes {
            let offset = u64::from_le_bytes(read_bytes(&mut input)?);
            let length = u64::from_le_bytes(read_bytes(&mut input)?);
            if !lies_before(offset, Some(length)) {
                return Err(OpenError::Damaged);
            }
            state.indexes.push((offset, length));
        }
        // A string takes at least one byte, for its length.
        if state.games() != save.games || values > state.lengths()[VALUES] {
            return Err(OpenError::Damaged);
        }
        Ok(state)
    }

    pub(super) fn bytes(&self) -> Vec<u8> {
        let save = Save {
            previous: self.previous,
            saved: self.saved,
            games: self.games(),
        };
        let mut bytes = save.bytes().to_vec();
        bytes.extend_from_slice(&self.values.to_le_bytes());
        for count in [self.segments.len(), self.indexes.len()] {
            let count = u32::try_from(count).unwrap_or(u32::MAX);
            bytes.extend_from_slice(&count.to_le_bytes());
        }
        for StoredSegment { segment, .. } in &self.segments {
            bytes.extend_from_slice(&segment.offset.to_le_bytes());
            bytes.extend_from_slice(&segment.games.to_le_bytes());
            for length in segment.lengths {
                bytes.extend_from_slice(&length.to_le_bytes());
            }
            bytes.extend_from_slice(&segment.packed.to_le_bytes());
            bytes.extend_from_slice(&segment.checksum.to_le_bytes());
        }
        for (offset, length) in &self.indexes {
            bytes.extend_from_slice(&offset.to_le_bytes());
            bytes.extend_from_slice(&length.to_le_bytes());
        }
        bytes
    }

    /// Reads every block of these segments on several cores and compares its checksum.
    pub(super) fn verify(source: &Source, segments: &[StoredSegment]) -> io::Result<()> {
        const BLOCKS: usize = 512;
        let mut runs = Vec::new();
        for segment in segments {
            let blocks = 0..segment.blocks.count();
            runs.extend(blocks.step_by(BLOCKS).map(|first| (segment, first)));
        }
        index_file::in_order(
            runs.len(),
            |run| {
                let (segment, first) = runs[run];
                let mut buffer = Vec::new();
                for block in first..segment.blocks.count().min(first + BLOCKS) {
                    segment.block(source, (block * BLOCK) as u64, &mut buffer)?;
                }
                Ok(())
            },
            Ok,
        )
    }
}

/// Reads one part of all segments as if it were a file of its own.
pub(super) struct PartReader<'file> {
    source: &'file Source,
    segments: &'file [StoredSegment],
    part: usize,
    /// All segments, and the one and the block that the bytes below come from.
    all: &'file [StoredSegment],
    held: Option<(u64, u64)>,
    /// The bytes of the part before the next one to read.
    pub position: u64,
    block: Vec<u8>,
    /// The next byte and the end of the part in the block.
    next: usize,
    end: usize,
}

impl<'file> PartReader<'file> {
    pub(super) fn new(
        source: &'file Source,
        segments: &'file [StoredSegment],
        part: usize,
        position: u64,
    ) -> io::Result<Self> {
        let mut reader = Self {
            source,
            segments,
            part,
            all: segments,
            held: None,
            position,
            block: Vec::new(),
            next: 0,
            end: 0,
        };
        reader.seek(position)?;
        Ok(reader)
    }

    /// Goes on at this byte of the part. A block that is still in memory is not read again.
    pub(super) fn seek(&mut self, position: u64) -> io::Result<()> {
        let part = self.part;
        let end = |stored: &StoredSegment| stored.before[part] + stored.segment.lengths[part];
        if position > self.all.last().map_or(0, end) {
            return Err(damaged());
        }
        let first = self.all.partition_point(|stored| end(stored) <= position);
        self.segments = &self.all[first..];
        self.position = position;
        self.next = 0;
        self.end = 0;
        Ok(())
    }

    /// Reads the next bytes. A stored length can be wrong, so this sets memory aside only for
    /// bytes that are there.
    pub(super) fn read_vec(&mut self, length: u64) -> io::Result<Vec<u8>> {
        let mut bytes = Vec::new();
        if self.by_ref().take(length).read_to_end(&mut bytes)? as u64 != length {
            return Err(damaged());
        }
        Ok(bytes)
    }
}

impl BufRead for PartReader<'_> {
    fn fill_buf(&mut self) -> io::Result<&[u8]> {
        while self.next == self.end
            && let [stored, later @ ..] = self.segments
        {
            let read = self.position - stored.before[self.part];
            let length = stored.segment.lengths[self.part];
            if read == length {
                self.segments = later;
                continue;
            }
            let start = stored.segment.start(self.part);
            let block = (stored.segment.offset, (start + read) / BLOCK as u64);
            if self.held == Some(block) {
                self.next = usize::try_from((start + read) % BLOCK as u64).unwrap_or_default();
            } else {
                self.held = None;
                self.next = stored.block(self.source, start + read, &mut self.block)?;
                self.held = Some(block);
            }
            let left = usize::try_from(length - read).unwrap_or(usize::MAX);
            self.end = self.block.len().min(self.next.saturating_add(left));
        }
        Ok(&self.block[self.next..self.end])
    }

    fn consume(&mut self, count: usize) {
        self.next += count;
        self.position += count as u64;
    }
}

impl Read for PartReader<'_> {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        let available = self.fill_buf()?;
        let count = available.len().min(buffer.len());
        buffer[..count].copy_from_slice(&available[..count]);
        self.consume(count);
        Ok(count)
    }
}

#[cfg(test)]
mod tests {
    use std::fs::{self, File};
    use std::sync::Arc;
    use std::{env, io};

    use super::*;
    use crate::{DatabaseWriter, StagingDirectory};

    #[test]
    fn segments_that_claim_too_many_games_are_damage() -> io::Result<()> {
        let root = StagingDirectory::beside(&env::temp_dir().join("claims.zobrist"))?;
        let path = root.0.join("games.zobrist");
        DatabaseWriter::create(&path)?.finish()?;
        let file = File::options().read(true).write(true).open(&path)?;
        let source = Source::new(file);
        let end = fs::metadata(&path)?.len();
        for (games, sound) in [([0, 0], true), ([0, 1], false), ([u64::MAX, 2], false)] {
            let mut state = State::default();
            for games in games {
                let segment = Segment {
                    offset: HEADER,
                    games,
                    ..Segment::default()
                };
                state.segments.push(StoredSegment {
                    segment,
                    before: [0; PARTS],
                    games_before: 0,
                    blocks: Arc::default(),
                });
            }
            let bytes = state.bytes();
            source.write(&bytes, end)?;
            let place = Place {
                offset: end,
                length: u32::try_from(bytes.len()).unwrap(),
                checksum: crc32fast::hash(&bytes),
            };
            assert_eq!(State::read(&source, place).is_ok(), sound);
        }
        Ok(())
    }
}
