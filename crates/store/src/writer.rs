//! Writes games, their position indexes and the state that names them behind what a file holds.

use std::fs::{self, File};
use std::io;
use std::path::{Path, PathBuf};
use std::slice;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use zobrist_core::game::Game;

use crate::codec::{Encoder, damaged};
use crate::index_file::{Covered, PositionIndex};
use crate::storage::{
    BLOCK, HEADER, NEWEST, PARTS, PartReader, Place, Save, Segment, Source, State,
};
use crate::{Database, MAGIC, PendingWrite, StagingDirectory, VERSION, open_directory};

/// Games wait in memory until they have this many bytes, and larger segments stay as they are.
const SEGMENT: u64 = 64 * 1024 * 1024;
/// A search replays this many games without a noticeable wait.
const UNINDEXED: u64 = 128;
/// An index of more games is not written again with the games that follow them.
const LARGE_INDEX: u64 = 100_000;
/// Superseded bytes that a file may hold whatever its size.
const SMALL: u64 = 1024 * 1024;
/// The share of a collection that superseded bytes may add to its file, as one part in this many.
const SUPERSEDED: u64 = 8;

/// Writes bytes one after the other.
pub(super) struct Output {
    source: Arc<Source>,
    /// Where the next byte goes.
    pub offset: u64,
    waiting: Vec<u8>,
}

impl Output {
    fn new(source: Arc<Source>, offset: u64) -> Self {
        Self {
            source,
            offset,
            waiting: Vec::new(),
        }
    }

    pub(super) fn write(&mut self, bytes: &[u8]) -> io::Result<()> {
        const WAITING: usize = 1024 * 1024;
        self.waiting.extend_from_slice(bytes);
        self.offset += bytes.len() as u64;
        if self.waiting.len() >= WAITING {
            self.flush()?;
        }
        Ok(())
    }

    pub(super) fn flush(&mut self) -> io::Result<()> {
        let start = self.offset - self.waiting.len() as u64;
        self.source.write(&self.waiting, start)?;
        self.waiting.clear();
        Ok(())
    }
}

/// Adds games to a file. They belong to the collection once the header names the new state.
pub(super) struct Growth {
    output: Output,
    state: State,
    /// The index of the earlier games, whose places `state` names.
    index: Option<Arc<PositionIndex>>,
    pub encoder: Encoder,
    /// The parts of the games that wait for their segment, and the number of these games.
    pub parts: [Vec<u8>; PARTS],
    pub games: u64,
}

impl Growth {
    /// Starts a new collection in an empty file.
    pub(super) fn create(file: File) -> io::Result<Self> {
        let mut output = Output::new(Arc::new(Source::new(file)), 0);
        output.write(MAGIC)?;
        output.write(&VERSION.to_le_bytes())?;
        output.write(&Place::default().bytes())?;
        Ok(Self {
            output,
            state: State::default(),
            index: None,
            encoder: Encoder::default(),
            parts: Default::default(),
            games: 0,
        })
    }

    /// Continues a collection behind its newest state. Something can lie there already, if an
    /// append did not finish.
    pub(super) fn extend(earlier: &Database) -> io::Result<Self> {
        let end = earlier.place.end();
        earlier.source.file.set_len(end)?;
        Ok(Self {
            output: Output::new(Arc::clone(&earlier.source), end),
            state: State {
                previous: earlier.place.offset,
                ..State::clone(&earlier.state)
            },
            index: earlier.index.clone(),
            encoder: Encoder::after(earlier)?,
            parts: Default::default(),
            games: 0,
        })
    }

    /// Continues a collection in an empty file, without the bytes that it no longer needs.
    pub(super) fn rewrite(earlier: &Database, file: File, task: &PendingWrite) -> io::Result<Self> {
        let mut growth = Self::create(file)?;
        let mut saves = Vec::new();
        let mut next = earlier.place.offset;
        while next >= HEADER {
            let save = Save::read(&earlier.source, next)?;
            // Each state lies behind the one before it.
            next = if save.previous < next {
                save.previous
            } else {
                0
            };
            saves.push(save);
        }
        let mut previous = 0;
        for save in saves.into_iter().rev() {
            let offset = growth.output.offset;
            growth.output.write(&Save { previous, ..save }.bytes())?;
            previous = offset;
        }
        growth.state.previous = previous;
        for stored in &earlier.state.segments {
            task.check()?;
            let segments = slice::from_ref(stored);
            for part in 0..PARTS {
                let start = stored.before[part];
                let mut reader = PartReader::new(&earlier.source, segments, part, start)?;
                let mut bytes = reader.read_vec(stored.segment.lengths[part])?;
                growth.parts[part].append(&mut bytes);
            }
            growth.games += stored.segment.games;
            if growth.waiting() >= SEGMENT / 2 {
                growth.write_segment(growth.state.segments.len())?;
            }
        }
        growth.encoder = Encoder::after(earlier)?;
        growth.index.clone_from(&earlier.index);
        for &(offset, length) in &earlier.state.indexes {
            let start = growth.output.offset;
            let mut buffer = vec![0; BLOCK];
            let mut copied = 0;
            while copied < length {
                let count = usize::try_from(length - copied).map_or(BLOCK, |left| left.min(BLOCK));
                earlier.source.read(&mut buffer[..count], offset + copied)?;
                growth.output.write(&buffer[..count])?;
                copied += count as u64;
            }
            growth.state.indexes.push((start, length));
        }
        Ok(growth)
    }

    /// Whether the file would hold too many superseded bytes after another append.
    pub(super) fn is_wasteful(earlier: &Database) -> bool {
        let held = earlier.state.held();
        earlier.place.end() - held > (held / SUPERSEDED).max(SMALL)
    }

    pub(super) fn push(&mut self, game: &Game) -> io::Result<()> {
        self.encoder.push(game, &mut self.parts)?;
        self.games += 1;
        self.write_full_segment()
    }

    pub(super) fn write_full_segment(&mut self) -> io::Result<()> {
        if self.waiting() >= SEGMENT {
            self.write_segment(self.state.segments.len())?;
        }
        Ok(())
    }

    fn waiting(&self) -> u64 {
        self.parts.iter().map(|part| part.len() as u64).sum()
    }

    /// Writes the waiting games behind these segments. The games of the later ones come first.
    fn write_segment(&mut self, kept: usize) -> io::Result<()> {
        let merged = self.state.segments.split_off(kept);
        if let Some(first) = merged.first() {
            for (part, added) in self.parts.iter_mut().enumerate() {
                let start = first.before[part];
                let length = merged.iter().map(|merged| merged.segment.lengths[part]);
                let mut bytes = PartReader::new(&self.output.source, &merged, part, start)?
                    .read_vec(length.sum())?;
                bytes.append(added);
                *added = bytes;
            }
            self.games += merged
                .iter()
                .map(|merged| merged.segment.games)
                .sum::<u64>();
        }
        let mut segment = Segment {
            offset: self.output.offset,
            games: std::mem::take(&mut self.games),
            ..Segment::default()
        };
        let mut checksums = Vec::new();
        let mut block = Vec::with_capacity(BLOCK);
        for (length, part) in segment.lengths.iter_mut().zip(&mut self.parts) {
            *length = part.len() as u64;
            let mut bytes = part.as_slice();
            while !bytes.is_empty() {
                let (first, rest) = bytes.split_at(bytes.len().min(BLOCK - block.len()));
                block.extend_from_slice(first);
                bytes = rest;
                if block.len() == BLOCK {
                    checksums.push(crc32fast::hash(&block));
                    self.output.write(&block)?;
                    block.clear();
                }
            }
            part.clear();
        }
        if !block.is_empty() {
            checksums.push(crc32fast::hash(&block));
            self.output.write(&block)?;
        }
        let stored: Vec<_> = checksums.iter().flat_map(|sum| sum.to_le_bytes()).collect();
        segment.checksum = crc32fast::hash(&stored);
        self.output.write(&stored)?;
        self.output.flush()?;
        self.state.add(segment, checksums.into());
        Ok(())
    }

    /// Writes the waiting games, together with small segments before them, the index that they
    /// need and the new state. Returns the collection as it will be once the header names it.
    pub(super) fn finish(mut self, target: &Path, task: &PendingWrite) -> io::Result<Database> {
        // The last parts of an upgraded collection can follow all its games.
        if self.waiting() > 0 {
            let mut length = self.waiting();
            let mut kept = self.state.segments.len();
            // Sizes that at least double keep the number of segments small, and write each game
            // again only rarely.
            while let Some(last) = self.state.segments[..kept].last()
                && last.segment.length() <= length * 2
                && last.segment.length() + length <= SEGMENT
            {
                length += last.segment.length();
                kept -= 1;
            }
            self.write_segment(kept)?;
        }
        self.state.values = self.encoder.values();
        self.write_index(target, task)?;
        let saved = SystemTime::now().duration_since(UNIX_EPOCH);
        let saved = saved.map_or(0, |time| time.as_millis());
        self.state.saved = u64::try_from(saved).unwrap_or(u64::MAX);
        let bytes = self.state.bytes();
        let place = Place {
            offset: self.output.offset,
            length: u32::try_from(bytes.len()).map_err(io::Error::other)?,
            checksum: crc32fast::hash(&bytes),
        };
        self.output.write(&bytes)?;
        self.output.flush()?;
        let written = Database::at(self.output.source, place).map_err(io::Error::other)?;
        if written.index.is_none() && !written.state.indexes.is_empty() {
            return Err(damaged());
        }
        Ok(written)
    }

    /// Writes an index for the games that have none if they are many, and for those of small
    /// indexes before them.
    fn write_index(&mut self, target: &Path, task: &PendingWrite) -> io::Result<()> {
        let pieces = self.index.as_ref().map_or(&[][..], |index| &index.pieces);
        let covered = |kept: usize| {
            let last = kept.checked_sub(1).map(|last| pieces[last].covered);
            last.unwrap_or_default()
        };
        let all = self.state.games();
        let mut kept = pieces.len();
        if all - covered(kept).games >= UNINDEXED {
            while kept > 0 {
                let games = covered(kept).games - covered(kept - 1).games;
                let later = all - covered(kept).games;
                if games > later * 2 || games + later > LARGE_INDEX {
                    break;
                }
                kept -= 1;
            }
            let covered: Covered = covered(kept);
            let collection = Database {
                source: Arc::clone(&self.output.source),
                place: Place::default(),
                state: Arc::new(self.state.clone()),
                indexes: Arc::default(),
                index: self.index.clone(),
            };
            let folder = task.stage(target, Ok)?;
            let place = collection.write_index(covered, &mut self.output, &folder, task)?;
            self.state.indexes.truncate(kept);
            self.state.indexes.push(place);
        } else {
            // Without damage this keeps them all.
            self.state.indexes.truncate(kept);
        }
        Ok(())
    }
}

impl Database {
    /// Lets the header of the file name the state that this database shows.
    pub(super) fn publish(&self) -> io::Result<()> {
        // The bytes lie in one sector, so that a crash cannot separate them.
        self.source.write(&self.place.bytes(), NEWEST)
    }
}

/// Accepts one game at a time. Finishing the writer publishes the complete database.
pub struct DatabaseWriter {
    target: PathBuf,
    staging: Arc<StagingDirectory>,
    growth: Option<Growth>,
}

impl DatabaseWriter {
    /// Starts a database in the target's directory. An existing target is refused.
    pub fn create(target: &Path) -> io::Result<Self> {
        Self::create_for_task(target, &PendingWrite::default())
    }

    pub(super) fn create_for_task(target: &Path, task: &PendingWrite) -> io::Result<Self> {
        let target = std::path::absolute(target)?;
        match fs::symlink_metadata(&target) {
            Ok(_) => return Err(io::ErrorKind::AlreadyExists.into()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
        let (staging, file) = stage(&target, task)?;
        Ok(Self {
            target,
            staging,
            growth: Some(Growth::create(file)?),
        })
    }

    /// Adds one game. After a write error the writer can only be discarded.
    pub fn push(&mut self, game: &Game) -> io::Result<()> {
        let growth = self.growth.as_mut().ok_or_else(failed_push)?;
        let result = growth.push(game);
        if result.is_err() {
            self.growth = None;
        }
        result
    }

    /// Syncs the file, publishes it without replacing any other, and syncs the directory.
    pub fn finish(self) -> io::Result<()> {
        self.finish_for_task(&PendingWrite::default(), || ())
    }

    pub(super) fn finish_for_task<T>(
        mut self,
        task: &PendingWrite,
        before_publication: impl FnOnce() -> T,
    ) -> io::Result<T> {
        let parent = self.staging.0.parent().ok_or(io::ErrorKind::InvalidInput)?;
        let directory = open_directory(parent)?;
        let path = self.complete(task)?;
        task.check()?;
        let prepared = before_publication();
        task.begin_publication()?;
        fs::hard_link(path, &self.target)?;
        drop(self.staging);
        directory.sync_all()?;
        Ok(prepared)
    }

    /// Completes the file and returns its path in the staging folder.
    pub(super) fn complete(&mut self, task: &PendingWrite) -> io::Result<PathBuf> {
        let growth = self.growth.take().ok_or_else(failed_push)?;
        let written = growth.finish(&self.target, task)?;
        written.publish()?;
        written.source.file.sync_all()?;
        Ok(self.staging.0.join(STAGED))
    }
}

/// The name of an unfinished collection in its folder.
pub(super) const STAGED: &str = "database";

/// Creates the file of an unfinished collection in a folder beside the target.
pub(super) fn stage(
    target: &Path,
    task: &PendingWrite,
) -> io::Result<(Arc<StagingDirectory>, File)> {
    task.stage(target, |staging| {
        let file = File::options()
            .read(true)
            .write(true)
            .create_new(true)
            .open(staging.0.join(STAGED))?;
        Ok((staging, file))
    })
}

fn failed_push() -> io::Error {
    io::Error::other("a previous write to this database failed")
}
