//! Add games to a large collection without writing the games again that it has.
use std::fs::File;
use std::io::{self, BufWriter, Seek as _, SeekFrom, Write};
use std::iter;
use std::path::Path;

use zobrist_core::game::Game;

use crate::codec::{Decoder, Dictionary, Encoder, Location, damaged};
use crate::compose::{changed_collection, file_identity};
use crate::index_file::IndexFile;
use crate::{
    AppendedGame, CLOSING_BYTES, COPY_BUFFER, Database, FILE_HEADER, FIRST_PART, GROWN_VERSION,
    MAGIC, PARTS, Part, SEGMENT_ENTRY, Segment, copy_with_checksum, position_index_path,
};

/// A collection up to this many bytes is written again as a whole, which takes about 0.1 seconds.
/// Its file stays as short as one written at once, and older programs can read it.
const SMALL: u64 = 16 * 1024 * 1024;

/// The share of a collection that superseded bytes may add to its file, as one part in this many.
const SUPERSEDED: u64 = 8;

/// Adds a game behind the others, in the same file.
///
/// Returns none, and changes nothing, if the collection should be written again as a whole. That
/// is so when it is small, when its file would hold too many superseded bytes, or when the file
/// has a second name whose games must stay as they are.
pub(super) fn append_in_place(path: &Path, game: &Game) -> io::Result<Option<AppendedGame>> {
    let Some(target) = open_alone(path)? else {
        return Ok(None);
    };
    // The reader has its own cursor, because the writer moves the other one.
    let source = File::open(path)?;
    if file_identity(&source)? != file_identity(&target)? {
        return Err(changed_collection());
    }
    let earlier = Database::unverified(source).map_err(io::Error::other)?;
    if earlier.end <= SMALL {
        return Ok(None);
    }
    let Some(growth) = Growth::of(&earlier, path, game)? else {
        return Ok(None);
    };
    // Until the end below moves, readers ignore what is written here. After an error or a crash
    // it stays there until the next append.
    let end = growth.write(&target)?;
    target.sync_data()?;
    growth.verify(File::open(path)?, end, game)?;
    // Both fields change in one write to one sector, so that a crash cannot separate them.
    let mut fields = GROWN_VERSION.to_le_bytes().to_vec();
    fields.extend_from_slice(&(end - FILE_HEADER).to_le_bytes());
    (&target).seek(SeekFrom::Start(MAGIC.len() as u64))?;
    (&target).write_all(&fields)?;
    Ok(Some(AppendedGame {
        number: earlier.game_count() + 1,
        file_identity: earlier.file_identity()?,
        sync_error: target.sync_data().err(),
    }))
}

/// Opens the collection for writing, unless it cannot be changed in place. No other append can
/// change or replace it while the file is open.
fn open_alone(path: &Path) -> io::Result<Option<File>> {
    let mut options = File::options();
    options.read(true).write(true);
    #[cfg(windows)]
    let (file, links) = {
        use std::os::windows::fs::OpenOptionsExt as _;
        const READ_AND_DELETE: u32 = 1 | 4;
        const SHARING_VIOLATION: i32 = 32;
        // A lock would stop the readers. Denying write access stops only other appends.
        let file = match options.share_mode(READ_AND_DELETE).open(path) {
            Err(error) if error.raw_os_error() == Some(SHARING_VIOLATION) => return Ok(None),
            opened => opened?,
        };
        let links = winapi_util::file::information(&file)?.number_of_links();
        (file, links)
    };
    #[cfg(unix)]
    let (file, links) = {
        use std::os::unix::fs::MetadataExt as _;
        let file = options.open(path)?;
        file.try_lock()?;
        let links = file.metadata()?.nlink();
        (file, links)
    };
    if file.metadata()?.permissions().readonly() {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok((links == 1).then_some(file))
}

/// The segment that an append adds.
struct Growth<'collection> {
    earlier: &'collection Database,
    /// The number of segments that stay. The new one holds the games of the others again.
    kept: usize,
    added: [Vec<u8>; PARTS],
    earlier_values: u64,
    values: u64,
}

impl<'collection> Growth<'collection> {
    fn of(earlier: &'collection Database, path: &Path, game: &Game) -> io::Result<Option<Self>> {
        let mut names = Vec::new();
        let (length, checksum) = copy_with_checksum(earlier.part_reader(3, 0)?, &mut names)?;
        if (Part { length, checksum }) != earlier.parts[3] {
            return Err(damaged());
        }
        let earlier_values = match earlier.values {
            Some(count) => count,
            None => count_values(earlier, path)?,
        };
        let mut added = [const { Vec::new() }; PARTS];
        let mut encoder = Encoder::after_values(earlier, names.as_slice(), earlier_values)?;
        encoder.push(game, &mut added)?;

        let mut length: u64 = added.iter().map(|bytes| bytes.len() as u64).sum();
        let mut kept = earlier.segments.len();
        while let Some(last) = earlier.segments[..kept].last()
            && last.length() <= length.saturating_mul(2)
        {
            length += last.length();
            kept -= 1;
        }
        let segments = &earlier.segments[..kept];
        let held: u64 = segments.iter().map(Segment::length).sum::<u64>() + length;
        let end = earlier.end + length + (kept as u64 + 1) * SEGMENT_ENTRY + CLOSING_BYTES;
        if end - FIRST_PART - held > held / SUPERSEDED {
            return Ok(None);
        }
        Ok(Some(Self {
            earlier,
            kept,
            added,
            earlier_values,
            values: encoder.values(),
        }))
    }

    /// Writes the segment and the table after the end of the collection. Returns the new end.
    fn write(&self, mut target: &File) -> io::Result<u64> {
        let earlier = self.earlier;
        let offset = earlier.end;
        if target.metadata()?.len() > offset {
            target.set_len(offset)?;
        }
        target.seek(SeekFrom::Start(offset))?;
        let mut target = BufWriter::with_capacity(COPY_BUFFER, target);
        let (kept, merged) = earlier.segments.split_at(self.kept);
        let mut parts = [Part::default(); PARTS];
        for (number, (part, added)) in parts.iter_mut().zip(&self.added).enumerate() {
            for segment in merged {
                let (start, end) = segment.range(number);
                let source = earlier.range_reader(start, end);
                let (length, checksum) = copy_with_checksum(source, &mut target)?;
                if (Part { length, checksum }) != segment.parts[number] {
                    return Err(damaged());
                }
                part.extend(segment.parts[number]);
            }
            target.write_all(added)?;
            part.extend(Part {
                length: added.len() as u64,
                checksum: crc32fast::hash(added),
            });
        }
        let segment = Segment { offset, parts };
        let mut table = Vec::new();
        for segment in kept.iter().chain(iter::once(&segment)) {
            table.extend_from_slice(&segment.offset.to_le_bytes());
            for part in segment.parts {
                table.extend_from_slice(&part.length.to_le_bytes());
                table.extend_from_slice(&part.checksum.to_le_bytes());
            }
        }
        let end = offset + segment.length() + table.len() as u64 + CLOSING_BYTES;
        for number in [self.values, self.kept as u64 + 1, end] {
            table.extend_from_slice(&number.to_le_bytes());
        }
        target.write_all(&table)?;
        target.write_all(&crc32fast::hash(&table).to_le_bytes())?;
        target.flush()?;
        Ok(end)
    }

    /// Reads the segment and the game back before the collection includes them.
    fn verify(&self, file: File, end: u64, game: &Game) -> io::Result<()> {
        let earlier = self.earlier;
        let changed = |problem: &str| io::Error::new(io::ErrorKind::InvalidData, problem);
        let result = Database::grown(file, end).map_err(io::Error::other)?;
        let (kept, added) = result.segments.split_at(self.kept);
        result.verify(added).map_err(io::Error::other)?;
        let mut parts = earlier.parts;
        for (part, bytes) in parts.iter_mut().zip(&self.added) {
            part.extend(Part {
                length: bytes.len() as u64,
                checksum: crc32fast::hash(bytes),
            });
        }
        if kept != &earlier.segments[..self.kept] || result.parts != parts {
            return Err(changed("The existing games did not read back unchanged."));
        }
        let dictionary =
            Dictionary::of_added(&result, self.earlier_values, earlier.parts[4].length)?;
        let mut decoder = Decoder::with_dictionary(
            &result,
            &dictionary,
            earlier.game_count(),
            Location::after(earlier),
        )?;
        if decoder.next_game()?.as_ref() != Some(game) || decoder.next_game()?.is_some() {
            return Err(changed("The new game did not read back unchanged."));
        }
        Ok(())
    }
}

/// Counts the tag values of a version 1 file, which does not say how many it has.
fn count_values(collection: &Database, path: &Path) -> io::Result<u64> {
    let index =
        File::open(position_index_path(path)).and_then(|file| IndexFile::read(file, collection));
    let mut values = Values::default();
    if let Ok(index) = index {
        // The index was bound to exactly these bytes when it was opened.
        io::copy(
            &mut collection.part_reader(4, index.values_length)?,
            &mut values,
        )?;
        values.count += index.values;
    } else {
        let source = collection.part_reader(4, 0)?;
        let (length, checksum) = copy_with_checksum(source, &mut values)?;
        if (Part { length, checksum }) != collection.parts[4] {
            return Err(damaged());
        }
    }
    if values.missing > 0 || values.read > 0 {
        return Err(damaged());
    }
    Ok(values.count)
}

/// Counts the strings that are written to it.
#[derive(Default)]
struct Values {
    count: u64,
    /// The bytes of the next length that are known, and how many they are.
    length: [u8; 8],
    read: usize,
    /// The bytes that the current string still lacks.
    missing: u64,
}

impl Write for Values {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        if self.missing > 0 {
            let count =
                usize::try_from(self.missing).map_or(bytes.len(), |all| all.min(bytes.len()));
            self.missing -= count as u64;
            return Ok(count);
        }
        let count = bytes.len().min(8 - self.read);
        self.length[self.read..self.read + count].copy_from_slice(&bytes[..count]);
        self.read += count;
        if self.read == 8 {
            self.read = 0;
            self.missing = u64::from_le_bytes(self.length);
            self.count += 1;
        }
        Ok(count)
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}
