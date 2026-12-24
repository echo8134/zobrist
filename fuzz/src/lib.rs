//! What the fuzz targets share: a limit on memory, scratch files and valid checksums.

use std::alloc::{GlobalAlloc, Layout, System};
use std::fs;
use std::ops::Range;
use std::path::{Path, PathBuf};
use std::process;
use std::sync::atomic::{AtomicUsize, Ordering};

/// Counts the bytes that the program holds, so that a target can fail on an input that takes far
/// more memory than its size explains, long before the machine runs out.
struct Counting;

static HELD: AtomicUsize = AtomicUsize::new(0);
static MOST: AtomicUsize = AtomicUsize::new(0);

#[global_allocator]
static ALLOCATOR: Counting = Counting;

fn add(bytes: usize) {
    let held = HELD.fetch_add(bytes, Ordering::Relaxed) + bytes;
    MOST.fetch_max(held, Ordering::Relaxed);
}

// SAFETY: Every call goes to the system allocator unchanged.
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        add(layout.size());
        unsafe { System.alloc(layout) }
    }

    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        add(layout.size());
        unsafe { System.alloc_zeroed(layout) }
    }

    unsafe fn dealloc(&self, pointer: *mut u8, layout: Layout) {
        HELD.fetch_sub(layout.size(), Ordering::Relaxed);
        unsafe { System.dealloc(pointer, layout) }
    }

    unsafe fn realloc(&self, pointer: *mut u8, layout: Layout, size: usize) -> *mut u8 {
        add(size);
        HELD.fetch_sub(layout.size(), Ordering::Relaxed);
        unsafe { System.realloc(pointer, layout, size) }
    }
}

/// Runs `work` and returns the most bytes that it held at one time on top of what was there.
pub fn most_held<T>(work: impl FnOnce() -> T) -> (T, usize) {
    let before = HELD.load(Ordering::Relaxed);
    MOST.store(before, Ordering::Relaxed);
    let result = work();
    (result, MOST.load(Ordering::Relaxed).saturating_sub(before))
}

/// Runs `work` and fails if it held more than a fixed amount and a multiple of its input.
pub fn within_memory<T>(
    input: usize,
    fixed: usize,
    per_byte: usize,
    work: impl FnOnce() -> T,
) -> T {
    let (result, held) = most_held(work);
    assert!(
        held <= fixed + per_byte * input,
        "{held} bytes held at one time for an input of {input} bytes"
    );
    result
}

/// A directory of this process. Set `TMPDIR` to a file system in memory, because every input is
/// written to a file first.
pub fn scratch() -> PathBuf {
    let path = std::env::temp_dir().join(format!("zobrist-fuzz-{}", process::id()));
    // An earlier process can have had the same number.
    fs::remove_dir_all(&path).ok();
    fs::create_dir_all(&path).expect("a scratch directory");
    path
}

/// Writes the input to a file, over an earlier one.
pub fn write(path: &Path, bytes: &[u8]) {
    fs::write(path, bytes).expect("the scratch directory takes files");
}

/// The next number of a small generator. Mutations need no better one.
pub fn random(seed: &mut u32) -> usize {
    *seed ^= *seed << 13;
    *seed ^= *seed >> 17;
    *seed ^= *seed << 5;
    *seed as usize
}

fn number<const N: usize>(bytes: &[u8], offset: usize) -> Option<[u8; N]> {
    bytes.get(offset..)?.first_chunk().copied()
}

fn u64_at(bytes: &[u8], offset: usize) -> Option<usize> {
    usize::try_from(u64::from_le_bytes(number(bytes, offset)?)).ok()
}

/// Makes the checksum behind these bytes match them.
fn seal(bytes: &mut [u8], content: Range<usize>) -> Option<()> {
    let checksum = crc32fast::hash(bytes.get(content.clone())?);
    bytes
        .get_mut(content.end..)?
        .first_chunk_mut()
        .map(|place: &mut [u8; 4]| *place = checksum.to_le_bytes())
}

const DATABASE_HEADER: usize = 20;
const PART_TABLE: usize = 7 * 24;

/// The seven parts of a game database.
pub fn database_parts(file: &[u8]) -> Option<[Vec<u8>; 7]> {
    let table = file.len().checked_sub(PART_TABLE + 4)?;
    let mut parts: [Vec<u8>; 7] = Default::default();
    for (index, part) in parts.iter_mut().enumerate() {
        let offset = u64_at(file, table + index * 24 + 4)?;
        let length = u64_at(file, table + index * 24 + 12)?;
        *part = file.get(offset..offset.checked_add(length)?)?.to_vec();
    }
    Some(parts)
}

/// A game database file of these parts with a matching table and checksums.
pub fn database_file(parts: &[Vec<u8>; 7]) -> Vec<u8> {
    let mut file = b"ZOBRIST\0\x01\0\0\0".to_vec();
    file.extend_from_slice(&[0; 8]);
    let mut table = Vec::with_capacity(PART_TABLE);
    for (kind, part) in (1_u32..).zip(parts) {
        table.extend_from_slice(&kind.to_le_bytes());
        table.extend_from_slice(&(file.len() as u64).to_le_bytes());
        table.extend_from_slice(&(part.len() as u64).to_le_bytes());
        table.extend_from_slice(&crc32fast::hash(part).to_le_bytes());
        file.extend_from_slice(part);
    }
    file.extend_from_slice(&table);
    file.extend_from_slice(&crc32fast::hash(&table).to_le_bytes());
    let segment = (file.len() - 12) as u64;
    file[12..DATABASE_HEADER].copy_from_slice(&segment.to_le_bytes());
    file
}

const INDEX_FOOTER: usize = 7 * 12 + 5 * 8 + 4 * 4;

/// Makes the checksums of a position index match its bytes again, wherever its directories still
/// lead to a place in the file. The reader refuses anything else before it reads the content.
pub fn seal_index(file: &mut [u8]) -> Option<()> {
    let footer = file.len().checked_sub(INDEX_FOOTER)?;
    let games = u64_at(file, footer)? / 18;
    let years = u64_at(file, footer + 84)?;
    let values = u64_at(file, footer + 92)?;
    let directory = u64_at(file, footer + 100)?;
    let value_blocks = u64_at(file, footer + 108)?.div_ceil(32);
    let buckets = u64_at(file, footer + 116)?;
    let blocks = games.div_ceil(32) + 1;
    let bucket_directory = directory.checked_add(blocks.checked_mul(8)?)?;
    let width = if games <= 1 << 24 { 5 } else { 6 };

    for block in 1..blocks {
        let start = u64_at(file, directory + (block - 1) * 8)?;
        let end = u64_at(file, directory + block * 8)?;
        if let Some(end) = end.checked_sub(4).filter(|end| start <= *end) {
            seal(file, start..end);
        }
    }
    for bucket in 0..buckets.min(1 << 16) {
        let place = u64_at(file, bucket_directory + bucket * 8)?;
        let (start, length) = (place >> 24, place & 0xff_ffff);
        let Some(length) = length.checked_sub(4) else {
            continue;
        };
        let common = number(file, start).map_or(0, u16::from_le_bytes);
        for row in 0..usize::from(common) {
            let Some(distance) = number::<5>(file, start + 2 + row * 7 + 2) else {
                break;
            };
            let mut bytes = [0; 8];
            bytes[..5].copy_from_slice(&distance);
            let distance = u64::from_le_bytes(bytes) as usize;
            if let Some(list) = start.checked_sub(distance) {
                seal_list(file, list, width);
            }
        }
        seal(file, start..start + length);
    }
    let mut group = values;
    for first in (0..value_blocks.min(1 << 16)).step_by(512) {
        let end = group.checked_add((value_blocks - first).min(512) * 8)?;
        if seal(file, group..end).is_none() {
            break;
        }
        group = end + 4;
    }
    for (content, checksum) in [
        (years..years.checked_add(games * 2)?, footer + 124),
        (directory..bucket_directory, footer + 128),
        (bucket_directory..footer, footer + 132),
    ] {
        let sum = crc32fast::hash(file.get(content)?);
        file[checksum..checksum + 4].copy_from_slice(&sum.to_le_bytes());
    }
    seal(file, footer..footer + INDEX_FOOTER - 4)
}

fn seal_list(file: &mut [u8], start: usize, width: usize) -> Option<()> {
    let count = u32::from_le_bytes(number(file, start + 10)?) as usize;
    let moves = usize::from(u16::from_le_bytes(number(file, start + 14)?));
    let head = start + 16 + moves * 18;
    seal(file, start..head)?;
    let mut group = head + 4;
    for first in (0..count).step_by(512) {
        let end = group + (count - first).min(512) * width;
        seal(file, group..end)?;
        group = end + 4;
    }
    Some(())
}
