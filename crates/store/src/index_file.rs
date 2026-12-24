//! A file beside a collection that answers a position search with a handful of short reads.
//!
//! The collection never depends on it. Delete it and searches scan the games again. It names
//! the length and checksum of every part it was made from, so it never serves other games.
//!
//! # File format, version 2
//!
//! All integers are little-endian. A variable-length integer holds seven bits per byte, lowest
//! first, and sets the high bit of every byte but the last. A game number counts from zero and
//! takes three bytes in a collection of at most 2²⁴ games, otherwise four. Every checksum is an
//! IEEE CRC-32 of the bytes named before it.
//!
//! The file starts with the eight bytes `ZOBPOSI\0` and a `u32` version. The regions follow in
//! this order.
//!
//! | Region | Content |
//! | --- | --- |
//! | Cards | Blocks of 32 games, each followed by its checksum. A block starts with four `u64` offsets of its first game: its index in Moves and its byte offsets in Start positions, Tags and Annotations. |
//! | Years | A `u16` per game. Bits 0–13 are the year of its date or `0x3fff`, bits 14–15 its result as in the games part. |
//! | Tag values | The `u64` offset in Tag values of every 32nd string from the first, in groups of 512, each followed by its checksum. |
//! | Positions | For each bucket, the lists it refers to and then the bucket. |
//! | Card directory | The `u64` file offset of each block, and of the end of the cards. |
//! | Bucket directory | A `u64` per bucket. Bits 0–23 are its length, bits 24–63 its file offset. |
//! | Footer | The `u64` length and `u32` checksum of each part of the collection, the `u64` file offsets of the years, the tag values and the card directory, the `u64` numbers of tag values and buckets, the checksums of the years and of both directories, and the checksum of the footer. |
//!
//! A card has a byte of flags (bits 0–1 the result, bit 2 a set-up position, bits 3–5 whether
//! an ECO code, White's and Black's ratings follow), the number of main-line moves, the length of
//! the set-up position in its part if it has one, and the texts of a game row: White, Black,
//! date, event, then those named by the flags. Numbers have variable length. A text is one more
//! than its number of bytes and its bytes, or a zero if it equals that text of the game before.
//!
//! ## Positions
//!
//! A position has an 80-bit key. The first bits choose its bucket, the next 16 are its tag there.
//! Positions with equal keys count as the same, which chance makes unlikely even in a billion of
//! them. Each game counts once, where it first reaches the position in its main line.
//!
//! A bucket has a `u16` number of common positions, then for each its tag and the distance of its
//! list before the bucket in five bytes. The tag and game number of every game with a less common
//! position follow, and the checksum. Tags can agree by chance, so a reader replays those games.
//!
//! A list belongs to a position that at least 32 games share. It starts with the ten bytes of the
//! key, a `u32` number of games and a `u16` number of moves. Each move has its `u16` code from
//! Moves (`0xfffe` for the end of the game) and four `u32` counts: games, White wins, Black wins
//! and draws. The checksum follows. The games come in order, in groups of 512, each followed by
//! its checksum. A game is its number, the ply of the position (255 means replay the game to find
//! it) and the index of its next move in this list.

use std::collections::VecDeque;
use std::fmt::Write as _;
use std::fs::{self, File};
use std::io::{self, BufRead, BufReader, BufWriter, Read, Seek, SeekFrom, Write};
use std::ops::{Range, RangeInclusive};
use std::path::{Path, PathBuf};
#[cfg(not(unix))]
use std::sync::Mutex;
use std::sync::{Arc, OnceLock};
use std::thread;

use crc32fast::Hasher;
use shakmaty::{Chess, Color, EnPassantMode, Outcome, Position};
use zobrist_core::game::Game;

use crate::codec::{
    Decoder, Dictionary, GAME_WIDTH, IndexedGame, Location, damaged, result_code, result_from_code,
};
use crate::{Database, PARTS, Part, PartReader, PendingWrite, PgnGameRow, pgn_year};

const MAGIC: &[u8; 8] = b"ZOBPOSI\0";
const VERSION: u32 = 2;
const HEADER: u64 = 12;
const FOOTER: usize = PARTS * 12 + 5 * 8 + 4 * 4;
const BLOCK_GAMES: u64 = 32;
const SPAN_BLOCKS: usize = 512;
const SPAN_GAMES: u64 = SPAN_BLOCKS as u64 * BLOCK_GAMES;
const COMMON_GAMES: usize = 32;
const BUCKET_GAMES: u64 = 512;
const GROUP: usize = 512;
/// How many games of a list to read at once when most of it is needed.
const SCAN: usize = 128 * GROUP;
// The number of partitions is fixed by the first byte of a key, which their files leave out.
const PARTITIONS: usize = 256;
/// The bytes of a game at a position in a partition, if the previous game there is close.
const ENTRY_BYTES: usize = 13;
const VALUE_STRIDE: u64 = 32;
const LINE_END: u16 = 0xfffe;
const UNKNOWN_YEAR: u16 = 0x3fff;
const LIST_COUNTS: usize = 18;
// Holds the counts of any list and its first group, so that a common position takes one read.
const LIST_START: usize = 8192;
pub(super) const READERS: usize = 8;
// Replaying this many games takes a few hundredths of a second.
const ADDED_GAMES: u64 = 10_000;

/// A key does not depend on the order of moves, the clocks or the castling mode.
#[derive(Clone, Copy, PartialEq, Eq)]
struct Key {
    high: u64,
    low: u16,
}

impl Key {
    fn new(position: &Chess) -> Self {
        // Fractional digits of pi. Stored files depend on them.
        const LANES: [[u64; 6]; 2] = [
            [
                0x243f_6a88_85a3_08d3,
                0x1319_8a2e_0370_7344,
                0xa409_3822_299f_31d0,
                0x082e_fa98_ec4e_6c89,
                0x4528_21e6_38d0_1377,
                0xbe54_66cf_34e9_0c6c,
            ],
            [
                0xc0ac_29b7_c97c_50dd,
                0x3f84_d5b5_b547_0917,
                0x9216_d5d9_8979_fb1b,
                0xd131_0ba6_98df_b5ac,
                0x2ffd_72db_d01a_dfb7,
                0xb8e1_afed_6a26_7e96,
            ],
        ];
        let board = position.board();
        let en_passant = position
            .ep_square(EnPassantMode::Legal)
            .map_or(64, u64::from);
        // The kings are the pieces that no other set holds.
        let sets = [
            (board.white().0, board.black().0),
            (board.pawns().0, board.knights().0),
            (board.bishops().0, board.rooks().0),
            (board.queens().0, position.castles().castling_rights().0),
            (u64::from(position.turn() == Color::White), en_passant),
        ];
        let [high, low] = LANES.map(|lane| {
            sets.iter().zip(lane).fold(lane[5], |state, (set, digits)| {
                let (low, high) = (set.0 ^ digits).carrying_mul(set.1 ^ state, 0);
                low ^ high
            })
        });
        let [first, second, ..] = low.to_le_bytes();
        Self {
            high,
            low: u16::from_le_bytes([first, second]),
        }
    }

    fn bytes(self) -> [u8; 10] {
        let mut bytes = [0; 10];
        bytes[..8].copy_from_slice(&self.high.to_be_bytes());
        bytes[8..].copy_from_slice(&self.low.to_be_bytes());
        bytes
    }

    fn bucket(self, bits: u32) -> io::Result<usize> {
        usize::try_from(self.high >> (64 - bits)).map_err(|_| damaged())
    }

    /// The bits that tell the positions of one bucket apart.
    fn tag(self, bits: u32) -> [u8; 2] {
        let [first, second, ..] = (self.high << bits).to_be_bytes();
        [first, second]
    }
}

fn number_bytes(games: u64) -> usize {
    if games <= 1 << 24 { 3 } else { 4 }
}

fn write_number(output: &mut Vec<u8>, game: u32, width: usize) {
    output.extend_from_slice(&game.to_le_bytes()[..width]);
}

fn read_number(bytes: &[u8]) -> u64 {
    let mut number = [0; 8];
    number[..bytes.len()].copy_from_slice(bytes);
    u64::from_le_bytes(number)
}

fn write_length(output: &mut Vec<u8>, mut value: u64) {
    loop {
        let [low, ..] = value.to_le_bytes();
        value >>= 7;
        if value == 0 {
            output.push(low & 0x7f);
            return;
        }
        output.push(low | 0x80);
    }
}

fn read_length(input: &mut &[u8]) -> io::Result<u64> {
    let mut value = 0;
    for shift in (0..64).step_by(7) {
        let [byte] = crate::read_bytes(input)?;
        value |= u64::from(byte & 0x7f) << shift;
        if byte & 0x80 == 0 {
            return Ok(value);
        }
    }
    Err(damaged())
}

fn seal(bytes: &mut Vec<u8>, start: usize) {
    let checksum = crc32fast::hash(&bytes[start..]);
    bytes.extend_from_slice(&checksum.to_le_bytes());
}

fn unseal(bytes: &[u8]) -> io::Result<&[u8]> {
    let (content, checksum) = bytes.split_last_chunk().ok_or_else(damaged)?;
    if crc32fast::hash(content) == u32::from_le_bytes(*checksum) {
        Ok(content)
    } else {
        Err(damaged())
    }
}

/// Runs jobs on several cores and hands over their results in order. Only as many results as
/// there are threads are in memory at any time.
pub(super) fn in_order<T: Send>(
    jobs: usize,
    work: impl Fn(usize) -> io::Result<T> + Sync,
    mut take: impl FnMut(T) -> io::Result<()>,
) -> io::Result<()> {
    // More threads would mostly wait for the disk, and each needs its own share of memory.
    let threads = thread::available_parallelism()
        .map_or(1, usize::from)
        .min(8);
    let work = &work;
    thread::scope(|scope| {
        let mut running = VecDeque::new();
        for job in 0..jobs {
            running.push_back(start(scope, move || work(job)));
            if running.len() == threads
                && let Some(first) = running.pop_front()
            {
                take(first()?)?;
            }
        }
        running.into_iter().try_for_each(|job| take(job()?))
    })
}

/// Reads scattered records with several readers, since a disk answers them side by side.
pub(super) fn read_together<T: Sync, R: Send>(
    items: &[T],
    read: impl Fn(&T) -> io::Result<R> + Sync,
) -> io::Result<Vec<R>> {
    let share = items.len().div_ceil(READERS).max(2);
    let read = &read;
    thread::scope(|scope| {
        let mut shares = items.chunks(share);
        let first = shares.next().unwrap_or_default();
        let others: Vec<_> = shares
            .map(|share| {
                start(scope, move || {
                    share.iter().map(read).collect::<io::Result<Vec<_>>>()
                })
            })
            .collect();
        let mut results: Vec<R> = first.iter().map(read).collect::<io::Result<_>>()?;
        for other in others {
            results.extend(other()?);
        }
        Ok(results)
    })
}

/// Starts the work on a thread of its own and returns what waits for its result. A busy server
/// can reach its limit of threads, and then the work runs on the thread that waits.
fn start<'scope, T: Send + 'scope>(
    scope: &'scope thread::Scope<'scope, '_>,
    work: impl Fn() -> T + Copy + Send + 'scope,
) -> impl FnOnce() -> T {
    let running = thread::Builder::new().spawn_scoped(scope, work);
    move || match running {
        Ok(running) => running
            .join()
            .unwrap_or_else(|panic| std::panic::resume_unwind(panic)),
        Err(_) => work(),
    }
}

/// The part of the index that one run of games contributes.
struct Span {
    cards: Vec<u8>,
    blocks: Vec<usize>,
    years: Vec<u16>,
    partitions: Vec<Vec<u8>>,
}

impl Span {
    fn read(database: &Database, locations: &[Location], first: u64, end: u64) -> io::Result<Self> {
        let mut span = Self {
            cards: Vec::new(),
            blocks: Vec::new(),
            years: Vec::new(),
            partitions: vec![Vec::new(); PARTITIONS],
        };
        let mut previous = vec![first; PARTITIONS];
        let location = |number: u64| {
            usize::try_from(number / BLOCK_GAMES)
                .ok()
                .and_then(|block| locations.get(block))
                .ok_or_else(damaged)
        };
        let mut decoder = Decoder::new(database, first, *location(first)?)?;
        let mut texts: [String; 7] = Default::default();
        let mut block = 0;
        for number in first..end {
            if number.is_multiple_of(BLOCK_GAMES) {
                block = span.cards.len();
                span.blocks.push(block);
                let location = location(number)?;
                for offset in [
                    location.move_index,
                    location.starts,
                    location.tags,
                    location.annotations,
                ] {
                    span.cards.extend_from_slice(&offset.to_le_bytes());
                }
                texts = Default::default();
            }
            let game = decoder.index_game(number + 1, |position, ply, next| {
                let [partition, key @ ..] = Key::new(position).bytes();
                let partition = usize::from(partition);
                let output = &mut span.partitions[partition];
                output.extend_from_slice(&key);
                output.push(u8::try_from(ply).unwrap_or(u8::MAX));
                output.extend_from_slice(&next.unwrap_or(LINE_END).to_le_bytes());
                write_length(output, number - previous[partition]);
                previous[partition] = number;
            })?;
            let year = pgn_year(&game.row.date).unwrap_or(UNKNOWN_YEAR);
            span.years
                .push(year | u16::from(result_code(game.result)) << 14);
            write_card(&mut span.cards, game, &mut texts);
            if (number + 1).is_multiple_of(BLOCK_GAMES) || number + 1 == database.game_count() {
                seal(&mut span.cards, block);
            }
        }
        Ok(span)
    }
}

fn write_card(output: &mut Vec<u8>, game: IndexedGame, previous: &mut [String; 7]) {
    let row = game.row;
    output.push(
        result_code(game.result)
            | u8::from(game.start_bytes != 0) << 2
            | u8::from(row.eco.is_some()) << 3
            | u8::from(row.white_elo.is_some()) << 4
            | u8::from(row.black_elo.is_some()) << 5,
    );
    write_length(output, game.moves);
    if game.start_bytes != 0 {
        write_length(output, game.start_bytes);
    }
    let texts = [
        Some(row.white),
        Some(row.black),
        Some(row.date),
        Some(row.event),
        row.eco,
        row.white_elo,
        row.black_elo,
    ];
    for (text, previous) in texts.into_iter().zip(previous) {
        let Some(text) = text else {
            continue;
        };
        if text == *previous {
            write_length(output, 0);
        } else {
            write_length(output, text.len() as u64 + 1);
            output.extend_from_slice(text.as_bytes());
            *previous = text;
        }
    }
}

/// One game at a position, as the partition files hold it.
#[derive(Clone, Copy, Default)]
struct Entry {
    high: u64,
    low: u16,
    next: u16,
    game: u32,
    ply: u8,
}

impl Entry {
    fn key(&self) -> Key {
        Key {
            high: self.high,
            low: self.low,
        }
    }
}

/// Where the runs of a partition lie in the temporary file, with their first game.
type Runs = Vec<(u64, usize, u64)>;

struct Partition<'a> {
    first: u8,
    bucket_bits: u32,
    width: usize,
    years: &'a [u16],
}

impl Partition<'_> {
    fn read(&self, file: &Path, runs: &Runs) -> io::Result<Vec<Vec<Entry>>> {
        let mut file = File::open(file)?;
        let buckets = 1_usize << (self.bucket_bits - 8);
        // Hashes spread evenly over the buckets, except for the few most common positions.
        let bytes: usize = runs.iter().map(|(_, length, _)| length).sum();
        let expected = bytes / ENTRY_BYTES / buckets;
        let mut entries: Vec<_> = (0..buckets)
            .map(|_| Vec::with_capacity(expected + expected / 4))
            .collect();
        let mut bytes = Vec::new();
        for &(offset, length, mut game) in runs {
            file.seek(SeekFrom::Start(offset))?;
            bytes.resize(length, 0);
            file.read_exact(&mut bytes)?;
            let mut run = bytes.as_slice();
            while !run.is_empty() {
                let key: [u8; 9] = crate::read_bytes(&mut run)?;
                let [ply, next @ ..] = crate::read_bytes::<3>(&mut run)?;
                game += read_length(&mut run)?;
                let mut high = [self.first; 8];
                high[1..].copy_from_slice(&key[..7]);
                let entry = Entry {
                    high: u64::from_be_bytes(high),
                    low: u16::from_be_bytes([key[7], key[8]]),
                    next: u16::from_le_bytes(next),
                    game: u32::try_from(game).map_err(|_| damaged())?,
                    ply,
                };
                entries[entry.key().bucket(self.bucket_bits)? % buckets].push(entry);
            }
        }
        Ok(entries)
    }

    /// Encodes the lists and buckets, and the place of each bucket relative to the first list.
    fn encode(&self, buckets: Vec<Vec<Entry>>) -> io::Result<(Vec<u8>, Vec<[usize; 2]>)> {
        let mut output = Vec::new();
        let mut places = Vec::with_capacity(buckets.len());
        for mut entries in buckets {
            // Equal keys stay in the order of games and plies.
            entries.sort_by_key(|entry| (entry.high, entry.low));
            let mut common = Vec::new();
            let mut rare = Vec::new();
            for games in entries.chunk_by_mut(|a, b| a.key() == b.key()) {
                let mut count = 0;
                for index in 0..games.len() {
                    // A game that repeats the position counts where it first reached it.
                    if count == 0 || games[count - 1].game != games[index].game {
                        games[count] = games[index];
                        count += 1;
                    }
                }
                let games = &games[..count];
                let tag = games[0].key().tag(self.bucket_bits);
                if count < COMMON_GAMES {
                    for entry in games {
                        rare.extend_from_slice(&tag);
                        write_number(&mut rare, entry.game, self.width);
                    }
                } else {
                    common.push((tag, output.len()));
                    self.write_list(&mut output, games)?;
                }
            }
            let start = output.len();
            let count = u16::try_from(common.len()).map_err(|_| too_large())?;
            output.extend_from_slice(&count.to_le_bytes());
            for (tag, list) in common {
                output.extend_from_slice(&tag);
                let distance = (start - list).to_le_bytes();
                output.extend_from_slice(&distance[..5]);
            }
            output.extend_from_slice(&rare);
            seal(&mut output, start);
            places.push([start, output.len() - start]);
        }
        Ok((output, places))
    }

    fn write_list(&self, output: &mut Vec<u8>, games: &[Entry]) -> io::Result<()> {
        let mut moves: Vec<(u16, [usize; 4])> = Vec::new();
        let mut rows = Vec::with_capacity(games.len() * (self.width + 2) + 64);
        for group in games.chunks(GROUP) {
            let start = rows.len();
            for entry in group {
                let index = moves
                    .iter()
                    .position(|(next, _)| *next == entry.next)
                    .unwrap_or_else(|| {
                        moves.push((entry.next, [0; 4]));
                        moves.len() - 1
                    });
                let game = usize::try_from(entry.game).map_err(|_| damaged())?;
                add_result(&mut moves[index].1, usize::from(self.years[game] >> 14));
                write_number(&mut rows, entry.game, self.width);
                rows.push(entry.ply);
                rows.push(u8::try_from(index).map_err(|_| damaged())?);
            }
            seal(&mut rows, start);
        }
        let start = output.len();
        output.extend_from_slice(&games[0].key().bytes());
        let count = u32::try_from(games.len()).map_err(|_| too_large())?;
        output.extend_from_slice(&count.to_le_bytes());
        let count = u16::try_from(moves.len()).map_err(|_| damaged())?;
        output.extend_from_slice(&count.to_le_bytes());
        for (next, counts) in moves {
            output.extend_from_slice(&next.to_le_bytes());
            for count in counts {
                let count = u32::try_from(count).map_err(|_| too_large())?;
                output.extend_from_slice(&count.to_le_bytes());
            }
        }
        seal(output, start);
        output.extend_from_slice(&rows);
        Ok(())
    }
}

fn too_large() -> io::Error {
    io::Error::new(
        io::ErrorKind::Unsupported,
        "The collection is too large for a position index",
    )
}

/// Counts and checksums what it passes on.
struct Output {
    file: BufWriter<File>,
    offset: u64,
}

impl Output {
    fn write(&mut self, bytes: &[u8]) -> io::Result<()> {
        self.file.write_all(bytes)?;
        self.offset += bytes.len() as u64;
        Ok(())
    }

    /// Writes numbers and returns their checksum.
    fn write_table<const N: usize>(
        &mut self,
        rows: impl Iterator<Item = [u8; N]>,
    ) -> io::Result<u32> {
        let mut checksum = Hasher::new();
        for row in rows {
            checksum.update(&row);
            self.write(&row)?;
        }
        Ok(checksum.finalize())
    }
}

/// What the cards leave for the rest of the index.
struct Cards {
    blocks: Vec<u64>,
    years: Vec<u16>,
    runs: Vec<Runs>,
}

/// Where commands keep the position index of a collection, as in `games.zobrist.positions`.
#[must_use]
pub fn position_index_path(database: &Path) -> PathBuf {
    database.with_added_extension("positions")
}

impl Database {
    /// Writes a file that lets [`Self::use_position_index`] find positions without scanning.
    ///
    /// Every main line is validated. The file replaces an earlier index at that path. Until
    /// then the work needs about 13 bytes of disk space per move next to it. Its memory grows with
    /// the collection, to about 240 bytes per game. The owner must call [`PendingWrite::finish`]
    /// once it has recorded the new file.
    pub fn write_position_index(&self, target: &Path, task: &PendingWrite) -> io::Result<()> {
        let target = std::path::absolute(target)?;
        let parent = crate::open_directory(target.parent().ok_or(io::ErrorKind::InvalidInput)?)?;
        let (staging, file, unsorted) = task.stage(&target, |staging| {
            let file = File::create_new(staging.0.join("index"))?;
            let unsorted = File::create_new(staging.0.join("entries"))?;
            Ok((staging, file, unsorted))
        })?;
        let mut output = Output {
            file: BufWriter::new(file),
            offset: 0,
        };
        output.write(MAGIC)?;
        output.write(&VERSION.to_le_bytes())?;
        let Cards {
            blocks,
            years,
            runs,
        } = self.write_cards(&mut output, unsorted, task)?;
        let years_offset = output.offset;
        let years_checksum = output.write_table(years.iter().map(|year| year.to_le_bytes()))?;
        let values_offset = output.offset;
        let values = self.write_values(&mut output, task)?;
        let unsorted = staging.0.join("entries");
        let buckets = self.write_positions(&mut output, &unsorted, &runs, &years, task)?;
        fs::remove_file(unsorted)?;

        let directory_offset = output.offset;
        let blocks_checksum = output.write_table(blocks.iter().map(|block| block.to_le_bytes()))?;
        let buckets_checksum =
            output.write_table(buckets.iter().map(|bucket| bucket.to_le_bytes()))?;
        let mut footer = Vec::with_capacity(FOOTER);
        for part in &self.parts {
            footer.extend_from_slice(&part.length.to_le_bytes());
            footer.extend_from_slice(&part.checksum.to_le_bytes());
        }
        for number in [
            years_offset,
            values_offset,
            directory_offset,
            values,
            buckets.len() as u64,
        ] {
            footer.extend_from_slice(&number.to_le_bytes());
        }
        for checksum in [years_checksum, blocks_checksum, buckets_checksum] {
            footer.extend_from_slice(&checksum.to_le_bytes());
        }
        seal(&mut footer, 0);
        output.write(&footer)?;
        output.file.flush()?;
        output.file.get_ref().sync_all()?;
        drop(output);
        task.begin_publication()?;
        fs::rename(staging.0.join("index"), &target)?;
        drop(staging);
        parent.sync_all()
    }

    fn write_cards(
        &self,
        output: &mut Output,
        mut unsorted: File,
        task: &PendingWrite,
    ) -> io::Result<Cards> {
        let games = self.game_count();
        u32::try_from(games).map_err(|_| too_large())?;
        let locations = self.block_locations()?;
        let mut cards = Cards {
            blocks: Vec::with_capacity(locations.len() + 1),
            years: Vec::new(),
            runs: vec![Runs::new(); PARTITIONS],
        };
        let spans = usize::try_from(games.div_ceil(SPAN_GAMES)).map_err(|_| too_large())?;
        let mut written = 0;
        in_order(
            spans,
            |span| {
                task.check()?;
                let first = span as u64 * SPAN_GAMES;
                Span::read(self, &locations, first, games.min(first + SPAN_GAMES))
            },
            |span| {
                let starts = span.blocks.iter().map(|start| *start as u64);
                cards
                    .blocks
                    .extend(starts.map(|start| output.offset + start));
                output.write(&span.cards)?;
                let first = cards.years.len() as u64;
                cards.years.extend(span.years);
                for (runs, bytes) in cards.runs.iter_mut().zip(span.partitions) {
                    unsorted.write_all(&bytes)?;
                    runs.push((written, bytes.len(), first));
                    written += bytes.len() as u64;
                }
                Ok(())
            },
        )?;
        cards.blocks.push(output.offset);
        Ok(cards)
    }

    /// Writes where the tag values lie and returns their number.
    fn write_values(&self, output: &mut Output, task: &PendingWrite) -> io::Result<u64> {
        let mut part = self.reader(4, 0)?;
        let mut offset = 0;
        let mut values = 0;
        let mut group = Vec::new();
        while !part.fill_buf()?.is_empty() {
            if values % VALUE_STRIDE == 0 {
                group.extend_from_slice(&u64::to_le_bytes(offset));
                if group.len() == GROUP * 8 {
                    task.check()?;
                    seal(&mut group, 0);
                    output.write(&group)?;
                    group.clear();
                }
            }
            let length = u64::from_le_bytes(crate::read_bytes(&mut part)?);
            if io::copy(&mut part.by_ref().take(length), &mut io::sink())? != length {
                return Err(damaged());
            }
            offset += length + 8;
            values += 1;
        }
        if !group.is_empty() {
            seal(&mut group, 0);
            output.write(&group)?;
        }
        Ok(values)
    }

    /// Writes the lists and buckets, and returns the bucket directory.
    fn write_positions(
        &self,
        output: &mut Output,
        unsorted: &Path,
        runs: &[Runs],
        years: &[u16],
        task: &PendingWrite,
    ) -> io::Result<Vec<u64>> {
        let games = self.game_count();
        let positions = self.parts[1].length / 2 + games;
        let bucket_bits = (positions / BUCKET_GAMES).max(PARTITIONS as u64).ilog2();
        let mut buckets = Vec::new();
        in_order(
            PARTITIONS,
            |index| {
                task.check()?;
                let partition = Partition {
                    first: u8::try_from(index).map_err(|_| damaged())?,
                    bucket_bits,
                    width: number_bytes(games),
                    years,
                };
                partition.encode(partition.read(unsorted, &runs[index])?)
            },
            |(bytes, places)| {
                for [start, length] in places {
                    let start = output.offset + start as u64;
                    if length >= 1 << 24 || start >= 1 << 40 {
                        return Err(too_large());
                    }
                    buckets.push(start << 24 | length as u64);
                }
                output.write(&bytes)
            },
        )?;
        Ok(buckets)
    }

    /// Lets this handle and its later clones search through the index at this path.
    ///
    /// Returns false, and changes nothing, unless the file is a complete index that this version
    /// can read, of exactly these games or of all but the last 10,000. Searches replay the games
    /// that it lacks. Write a new index if this returns false. Damage found during a later search
    /// makes that search scan the games instead.
    pub fn use_position_index(&mut self, path: &Path) -> io::Result<bool> {
        let indexed = File::open(path).and_then(|file| {
            let index = Arc::new(IndexFile::read(file, self)?);
            // With its index the copy checks the added games without reading all tag values.
            let mut indexed = self.clone();
            indexed.index = Some(Arc::clone(&index));
            if index.games < self.game_count() {
                let mut decoder = Decoder::for_few_games(&indexed, index.games, index.end)?;
                for _ in index.games..self.game_count() {
                    decoder.inspect_main_line(|_, _| ())?;
                }
            }
            Ok(indexed)
        });
        match indexed {
            Ok(indexed) => {
                *self = indexed;
                Ok(true)
            }
            Err(error)
                if matches!(
                    error.kind(),
                    io::ErrorKind::NotFound
                        | io::ErrorKind::InvalidData
                        | io::ErrorKind::UnexpectedEof
                ) =>
            {
                Ok(false)
            }
            Err(error) => Err(error),
        }
    }

    /// Whether searches use a position index.
    #[must_use]
    pub fn has_position_index(&self) -> bool {
        self.index.is_some()
    }

    fn block_locations(&self) -> io::Result<Vec<Location>> {
        let mut decoder = Decoder::new(self, 0, Location::default())?;
        let mut locations = Vec::new();
        for number in 0..self.game_count() {
            if number.is_multiple_of(BLOCK_GAMES) {
                locations.push(decoder.location());
            }
            decoder.skip_stored_game()?;
        }
        decoder.check_end()?;
        Ok(locations)
    }

    /// Replays every game with its variations and returns what `visit` found, in stored order.
    pub(super) fn replay<T: Send>(
        &self,
        task: &PendingWrite,
        visit: impl Fn(&Game) -> Option<T> + Sync,
    ) -> io::Result<Vec<T>> {
        let games = self.game_count();
        let locations = self.block_locations()?;
        let spans: Vec<_> = locations
            .chunks(SPAN_BLOCKS)
            .map(|blocks| blocks[0])
            .collect();
        let mut results = Vec::new();
        in_order(
            spans.len(),
            |span| {
                task.check()?;
                let first = span as u64 * SPAN_GAMES;
                let mut decoder = Decoder::new(self, first, spans[span])?;
                let mut found = Vec::new();
                for _ in first..games.min(first + SPAN_GAMES) {
                    found.extend(decoder.next_game()?.as_ref().and_then(&visit));
                }
                Ok(found)
            },
            |found| {
                results.extend(found);
                Ok(())
            },
        )?;
        Ok(results)
    }

    /// Whether this part starts with the bytes of an earlier state with this checksum.
    pub(super) fn starts_with(&self, part: usize, earlier: Part) -> io::Result<bool> {
        let Some(added) = self.parts[part].length.checked_sub(earlier.length) else {
            return Ok(false);
        };
        let (length, checksum) =
            crate::copy_with_checksum(self.part_reader(part, earlier.length)?, io::sink())?;
        // The added bytes complete the checksum of the whole part only after the same start.
        let mut joined = Hasher::new_with_initial_len(earlier.checksum, earlier.length);
        joined.combine(&Hasher::new_with_initial_len(checksum, length));
        Ok(length == added && joined.finalize() == self.parts[part].checksum)
    }
}

/// An open index whose directories have been verified. Everything else is verified on each read.
#[derive(Debug)]
pub(super) struct IndexFile {
    file: File,
    #[cfg(not(unix))]
    cursor: Mutex<()>,
    /// Where the directories start.
    length: u64,
    /// The games of the index are the first of the collection.
    pub games: u64,
    /// Where the collection holds the first game that the index lacks.
    pub end: Location,
    blocks: Vec<u64>,
    buckets: Vec<u64>,
    years: OnceLock<Vec<u16>>,
    years_offset: u64,
    years_checksum: u32,
    values_offset: u64,
    /// The number of tag values and the length of their part when the index was written.
    pub values: u64,
    pub values_length: u64,
    pub dictionary: OnceLock<Dictionary>,
}

/// The main line and row of a game.
pub(super) struct Card {
    pub row: PgnGameRow,
    pub result: Outcome,
    pub location: Location,
    pub moves: u64,
    pub set_up: bool,
}

/// The games with a position.
pub(super) enum Games {
    Common(List),
    /// Games that may have the position, in ascending order. Replay them to find out.
    Candidates(Vec<u64>),
}

/// The games of a common position in their original order.
pub(super) struct List {
    pub count: usize,
    /// The stored codes of the next moves, or none where the game ends.
    pub moves: Vec<Option<u16>>,
    /// For each of these moves the games, White wins, Black wins and draws.
    pub counts: Vec<[usize; 4]>,
    games: u64,
    start: Vec<u8>,
}

/// Adjacent games of a list, and how often each next move was played in those that count.
pub(super) struct Run {
    ranks: Range<usize>,
    pub counts: Vec<[usize; 4]>,
}

impl Run {
    /// How many of the games have one of the selected next moves.
    pub(super) fn matching(&self, selected: Option<&[bool]>) -> usize {
        self.counts
            .iter()
            .enumerate()
            .filter(|(next, _)| selected.is_none_or(|selected| selected[*next]))
            .map(|(_, [games, ..])| games)
            .sum()
    }
}

pub(super) struct ListedGame {
    pub number: u64,
    /// Main-line moves before the position, or none if the game must be replayed to count them.
    pub ply: Option<usize>,
    pub next: usize,
}

impl IndexFile {
    pub(super) fn read(mut file: File, database: &Database) -> io::Result<Self> {
        if crate::read_bytes(&mut file)? != *MAGIC
            || u32::from_le_bytes(crate::read_bytes(&mut file)?) != VERSION
        {
            return Err(damaged());
        }
        let end = file
            .metadata()?
            .len()
            .checked_sub(FOOTER as u64)
            .filter(|end| *end >= HEADER)
            .ok_or_else(damaged)?;
        file.seek(SeekFrom::Start(end))?;
        let footer = crate::read_bytes::<FOOTER>(&mut file)?;
        let mut footer = unseal(&footer)?;
        let mut parts = [Part::default(); PARTS];
        for part in &mut parts {
            part.length = u64::from_le_bytes(crate::read_bytes(&mut footer)?);
            part.checksum = u32::from_le_bytes(crate::read_bytes(&mut footer)?);
        }
        let games = parts[0].length / GAME_WIDTH;
        if database.game_count().saturating_sub(games) > ADDED_GAMES {
            return Err(damaged());
        }
        for (index, part) in parts.into_iter().enumerate() {
            if !database.starts_with(index, part)? {
                return Err(damaged());
            }
        }
        let mut number = || crate::read_bytes(&mut footer).map(u64::from_le_bytes);
        let [years_offset, values_offset, directory_offset] = [number()?, number()?, number()?];
        let [values, buckets] = [number()?, number()?];
        let mut checksum = || crate::read_bytes(&mut footer).map(u32::from_le_bytes);
        let [years_checksum, blocks_checksum, buckets_checksum] =
            [checksum()?, checksum()?, checksum()?];
        let blocks = games.div_ceil(BLOCK_GAMES) + 1;
        let directories = blocks
            .checked_add(buckets)
            .and_then(|count| count.checked_mul(8));
        let offsets = values.div_ceil(VALUE_STRIDE);
        let offsets = offsets * 8 + offsets.div_ceil(GROUP as u64) * 4;
        if !buckets.is_power_of_two()
            || buckets < PARTITIONS as u64
            || values_offset
                .checked_add(offsets)
                .is_none_or(|end| end > directory_offset)
            || directories.and_then(|length| directory_offset.checked_add(length)) != Some(end)
        {
            return Err(damaged());
        }
        file.seek(SeekFrom::Start(directory_offset))?;
        let mut file = BufReader::new(file);
        let blocks = read_table(&mut file, blocks, blocks_checksum)?;
        let buckets = read_table(&mut file, buckets, buckets_checksum)?;
        Ok(Self {
            file: file.into_inner(),
            #[cfg(not(unix))]
            cursor: Mutex::default(),
            length: directory_offset,
            games,
            end: Location {
                move_index: parts[1].length / 2,
                starts: parts[2].length,
                tags: parts[5].length,
                annotations: parts[6].length,
            },
            blocks,
            buckets,
            years: OnceLock::new(),
            years_offset,
            years_checksum,
            values_offset,
            values,
            values_length: parts[4].length,
            dictionary: OnceLock::new(),
        })
    }

    fn bytes(&self, offset: u64, length: usize) -> io::Result<Vec<u8>> {
        #[cfg(test)]
        static BYTES_READ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let reader = PartReader {
            #[cfg(test)]
            bytes_read: &BYTES_READ,
            #[cfg(not(unix))]
            cursor: &self.cursor,
            file: &self.file,
            part: 0,
            position: 0,
            next: offset,
            end: self.length,
            later: &[],
        };
        if offset > self.length {
            return Err(damaged());
        }
        reader.read_vec(length as u64)
    }

    fn block(&self, block: u64) -> io::Result<Vec<u8>> {
        let block = usize::try_from(block).map_err(|_| damaged())?;
        let [start, end] = self
            .blocks
            .get(block..)
            .and_then(|blocks| blocks.first_chunk::<2>())
            .ok_or_else(damaged)?;
        let length = end.checked_sub(*start).ok_or_else(damaged)?;
        self.bytes(*start, usize::try_from(length).map_err(|_| damaged())?)
    }

    /// The start of the block of this game, or the end of the index if it lacks the game.
    pub(super) fn near(&self, number: u64) -> io::Result<(u64, Location)> {
        if number >= self.games {
            return Ok((self.games, self.end));
        }
        let block = self.block(number / BLOCK_GAMES)?;
        let location = read_location(&mut unseal(&block)?)?;
        Ok((number - number % BLOCK_GAMES, location))
    }

    /// Reads the rows of these zero-based game numbers, which are in ascending order.
    pub(super) fn cards(&self, games: &[u64]) -> io::Result<Vec<Card>> {
        let blocks: Vec<_> = games
            .chunk_by(|a, b| a / BLOCK_GAMES == b / BLOCK_GAMES)
            .collect();
        let cards = read_together(&blocks, |games| self.block_cards(games))?;
        Ok(cards.into_iter().flatten().collect())
    }

    fn block_cards(&self, games: &[u64]) -> io::Result<Vec<Card>> {
        let block = games[0] / BLOCK_GAMES;
        let bytes = self.block(block)?;
        let mut stored = StoredCards::new(unseal(&bytes)?, block * BLOCK_GAMES)?;
        let mut cards = Vec::with_capacity(games.len());
        for &wanted in games {
            while stored.next < wanted {
                stored.read()?;
            }
            let location = stored.location;
            stored.read()?;
            let mut row = PgnGameRow::default();
            let result = stored.copy_to(&mut row)?;
            cards.push(Card {
                row,
                result,
                location,
                moves: stored.moves,
                set_up: stored.start_bytes != 0,
            });
        }
        Ok(cards)
    }

    /// Runs this work for the rows of adjacent games on several cores and hands over the results
    /// in the order of the games. The row changes from call to call.
    pub(super) fn select_rows<T: Default + Send>(
        &self,
        select: impl Fn(&mut T, &PgnGameRow) + Sync,
        mut take: impl FnMut(T),
    ) -> io::Result<()> {
        const BLOCKS: usize = 512;
        let blocks = self.blocks.len() - 1;
        in_order(
            blocks.div_ceil(BLOCKS),
            |run| {
                let first = run * BLOCKS;
                let blocks = &self.blocks[first..=blocks.min(first + BLOCKS)];
                let length = blocks[blocks.len() - 1].checked_sub(blocks[0]);
                let length = length.and_then(|length| usize::try_from(length).ok());
                let bytes = self.bytes(blocks[0], length.ok_or_else(damaged)?)?;
                let mut bytes = bytes.as_slice();
                let mut selected = T::default();
                let mut row = PgnGameRow::default();
                for (block, ends) in (first as u64..).zip(blocks.windows(2)) {
                    let length = ends[1].checked_sub(ends[0]);
                    let length = length.and_then(|length| usize::try_from(length).ok());
                    let (block_bytes, rest) = length
                        .and_then(|length| bytes.split_at_checked(length))
                        .ok_or_else(damaged)?;
                    bytes = rest;
                    let games = block * BLOCK_GAMES;
                    let mut stored = StoredCards::new(unseal(block_bytes)?, games)?;
                    while stored.next < self.games.min(games + BLOCK_GAMES) {
                        stored.read()?;
                        stored.copy_to(&mut row)?;
                        select(&mut selected, &row);
                    }
                }
                Ok(selected)
            },
            |selected| {
                take(selected);
                Ok(())
            },
        )
    }

    /// Reads one of the tag values of the indexed games.
    pub(super) fn value(&self, database: &Database, number: u64) -> io::Result<String> {
        let block = number / VALUE_STRIDE;
        let start = self.value_offset(block)?;
        let end = if (block + 1) * VALUE_STRIDE < self.values {
            self.value_offset(block + 1)?
        } else {
            self.values_length
        };
        let length = end.checked_sub(start).ok_or_else(damaged)?;
        let bytes = database.part_reader(4, start)?.read_vec(length)?;
        let mut rest = bytes.as_slice();
        let mut value = rest;
        for _ in 0..=number % VALUE_STRIDE {
            let length = u64::from_le_bytes(crate::read_bytes(&mut rest)?);
            let length = usize::try_from(length).map_err(|_| damaged())?;
            (value, rest) = rest.split_at_checked(length).ok_or_else(damaged)?;
        }
        String::from_utf8(value.to_vec()).map_err(|_| damaged())
    }

    fn value_offset(&self, block: u64) -> io::Result<u64> {
        const NUMBERS: u64 = GROUP as u64;
        let blocks = self.values.div_ceil(VALUE_STRIDE);
        let first = block - block % NUMBERS;
        let count = usize::try_from(NUMBERS.min(blocks - first)).map_err(|_| damaged())?;
        let offset = self.values_offset + first / NUMBERS * (NUMBERS * 8 + 4);
        let group = self.bytes(offset, count * 8 + 4)?;
        let (offsets, _) = unseal(&group)?.as_chunks();
        let index = usize::try_from(block - first).map_err(|_| damaged())?;
        Ok(u64::from_le_bytes(offsets[index]))
    }

    /// The year and result of every game.
    fn years(&self) -> io::Result<&[u16]> {
        if let Some(years) = self.years.get() {
            return Ok(years);
        }
        let length = usize::try_from(self.games * 2).map_err(|_| damaged())?;
        let bytes = self.bytes(self.years_offset, length)?;
        if crc32fast::hash(&bytes) != self.years_checksum {
            return Err(damaged());
        }
        let (years, _) = bytes.as_chunks();
        let years = years.iter().map(|year| u16::from_le_bytes(*year)).collect();
        Ok(self.years.get_or_init(|| years))
    }

    pub(super) fn find(&self, target: &Chess) -> io::Result<Games> {
        let key = Key::new(target);
        let bits = self.buckets.len().ilog2();
        let place = self.buckets[key.bucket(bits)?];
        let start = place >> 24;
        let length = usize::try_from(place & 0xff_ffff).map_err(|_| damaged())?;
        let bucket = self.bytes(start, length)?;
        let mut bucket = unseal(&bucket)?;
        let tag = key.tag(bits);
        for _ in 0..u16::from_le_bytes(crate::read_bytes(&mut bucket)?) {
            let [first, second, distance @ ..] = crate::read_bytes::<7>(&mut bucket)?;
            if [first, second] == tag {
                let list = start
                    .checked_sub(read_number(&distance))
                    .ok_or_else(damaged)?;
                if let Some(list) = self.list(key, list)? {
                    return Ok(Games::Common(list));
                }
            }
        }
        let width = 2 + number_bytes(self.games);
        let rare = bucket.len() / width;
        // Positions are ordered by the bits that follow those of the bucket.
        let mut low = 0;
        let mut high = rare;
        while low < high {
            let middle = low.midpoint(high);
            if bucket[middle * width..][..2] < tag[..] {
                low = middle + 1;
            } else {
                high = middle;
            }
        }
        let mut candidates: Vec<_> = bucket[low * width..]
            .chunks_exact(width)
            .take_while(|entry| entry[..2] == tag)
            .map(|entry| read_number(&entry[2..]))
            .collect();
        // Another position can have the same tag.
        candidates.sort_unstable();
        candidates.dedup();
        Ok(Games::Candidates(candidates))
    }

    /// The games to replay for a position, in ascending order.
    pub(super) fn games_with(&self, target: &Chess) -> io::Result<Vec<u64>> {
        let mut games = Vec::new();
        match self.find(target)? {
            Games::Candidates(candidates) => games = candidates,
            Games::Common(list) => self.visit_all(&list, |game| games.push(game.number))?,
        }
        Ok(games)
    }

    /// Reads the list at this offset, or none if it belongs to another position.
    fn list(&self, key: Key, offset: u64) -> io::Result<Option<List>> {
        let available = usize::try_from(self.length.saturating_sub(offset)).unwrap_or(usize::MAX);
        let mut start = self.bytes(offset, available.min(LIST_START))?;
        let moves = start
            .get(14..16)
            .and_then(<[u8]>::first_chunk)
            .ok_or_else(damaged)?;
        let moves = usize::from(u16::from_le_bytes(*moves));
        let length = 16 + moves * LIST_COUNTS + 4;
        let mut head = unseal(start.get(..length).ok_or_else(damaged)?)?;
        if crate::read_bytes(&mut head)? != key.bytes() {
            return Ok(None);
        }
        let count = u32::from_le_bytes(crate::read_bytes(&mut head)?);
        let count = usize::try_from(count).map_err(|_| damaged())?;
        head = &head[2..];
        let mut codes = Vec::with_capacity(moves);
        let mut counts = Vec::with_capacity(moves);
        for _ in 0..moves {
            let next = u16::from_le_bytes(crate::read_bytes(&mut head)?);
            codes.push((next != LINE_END).then_some(next));
            let mut row = [0; 4];
            for count in &mut row {
                *count = usize::try_from(u32::from_le_bytes(crate::read_bytes(&mut head)?))
                    .map_err(|_| damaged())?;
            }
            counts.push(row);
        }
        start.drain(..length);
        Ok(Some(List {
            count,
            moves: codes,
            counts,
            games: offset + length as u64,
            start,
        }))
    }

    /// Counts the next moves of a list, in several runs if only some years count.
    pub(super) fn runs(
        &self,
        list: &List,
        years: Option<&RangeInclusive<u16>>,
    ) -> io::Result<Vec<Run>> {
        let Some(years) = years else {
            return Ok(vec![Run {
                ranks: 0..list.count,
                counts: list.counts.clone(),
            }]);
        };
        let packed = self.years()?;
        let ranks: Vec<_> = (0..list.count).step_by(SCAN).collect();
        read_together(&ranks, |&rank| {
            let mut counts = vec![[0; 4]; list.moves.len()];
            self.visit_listed(list, rank, SCAN, |game| {
                if let Some(result) = result_within(packed, game.number, years)? {
                    add_result(&mut counts[game.next], result);
                }
                Ok(())
            })?;
            Ok(Run {
                ranks: rank..list.count.min(rank + SCAN),
                counts,
            })
        })
    }

    /// The games at these ranks among those that match the years and, if any, the next moves.
    /// The `hidden` numbers, in ascending order, have no rank.
    pub(super) fn page(
        &self,
        list: &List,
        runs: &[Run],
        selected: Option<&[bool]>,
        years: Option<&RangeInclusive<u16>>,
        hidden: &[u64],
        wanted: Range<usize>,
    ) -> io::Result<Vec<ListedGame>> {
        let mut page = Vec::with_capacity(wanted.len());
        if wanted.start >= list.count {
            return Ok(page);
        }
        if selected.is_none() && years.is_none() && hidden.is_empty() {
            self.visit_listed(list, wanted.start, wanted.len(), |game| {
                if page.len() < wanted.len() {
                    page.push(game);
                }
                Ok(())
            })?;
            return Ok(page);
        }
        let years = years
            .map(|years| self.years().map(|packed| (packed, years)))
            .transpose()?;
        let mut rank = 0;
        for run in runs {
            let end = rank + run.matching(selected);
            if hidden.is_empty() && end <= wanted.start {
                rank = end;
                continue;
            }
            for start in run.ranks.clone().step_by(SCAN) {
                if rank == end || rank >= wanted.end {
                    break;
                }
                self.visit_listed(list, start, SCAN, |game| {
                    if selected.is_some_and(|selected| !selected[game.next]) {
                        return Ok(());
                    }
                    if let Some((packed, years)) = years
                        && result_within(packed, game.number, years)?.is_none()
                    {
                        return Ok(());
                    }
                    if hidden.binary_search(&(game.number + 1)).is_ok() {
                        return Ok(());
                    }
                    if wanted.contains(&rank) {
                        page.push(game);
                    }
                    rank += 1;
                    Ok(())
                })?;
            }
        }
        Ok(page)
    }

    /// Visits every game of a list in ascending order.
    pub(super) fn visit_all(
        &self,
        list: &List,
        mut visit: impl FnMut(ListedGame),
    ) -> io::Result<()> {
        for rank in (0..list.count).step_by(SCAN) {
            self.visit_listed(list, rank, SCAN, |game| {
                visit(game);
                Ok(())
            })?;
        }
        Ok(())
    }

    /// Visits about as many games of a list as wanted, from this rank to the end of a group.
    fn visit_listed(
        &self,
        list: &List,
        rank: usize,
        wanted: usize,
        mut visit: impl FnMut(ListedGame) -> io::Result<()>,
    ) -> io::Result<()> {
        let width = number_bytes(self.games) + 2;
        let sealed = GROUP * width + 4;
        let skipped = rank / GROUP;
        let first = skipped * GROUP;
        let end = ((rank + wanted).div_ceil(GROUP) * GROUP).min(list.count);
        let count = end.checked_sub(first).ok_or_else(damaged)?;
        let offset = skipped * sealed;
        let length = count * width + count.div_ceil(GROUP) * 4;
        let read;
        let bytes = if let Some(bytes) = list.start.get(offset..offset + length) {
            bytes
        } else {
            read = self.bytes(list.games + offset as u64, length)?;
            read.as_slice()
        };
        let mut before = rank - first;
        for group in bytes.chunks(sealed) {
            for entry in unseal(group)?.chunks_exact(width).skip(before) {
                let [ply, next] = [entry[width - 2], entry[width - 1]];
                let next = usize::from(next);
                if next >= list.moves.len() {
                    return Err(damaged());
                }
                visit(ListedGame {
                    number: read_number(&entry[..width - 2]),
                    ply: (ply != u8::MAX).then_some(usize::from(ply)),
                    next,
                })?;
            }
            before = 0;
        }
        Ok(())
    }
}

/// The cards of one block, read one after the other.
struct StoredCards<'a> {
    input: &'a [u8],
    /// The game that the next card belongs to, and where the collection holds it.
    next: u64,
    location: Location,
    /// The last card that was read.
    flags: u8,
    moves: u64,
    start_bytes: u64,
    texts: [&'a str; 7],
}

impl<'a> StoredCards<'a> {
    fn new(mut input: &'a [u8], first: u64) -> io::Result<Self> {
        let location = read_location(&mut input)?;
        Ok(Self {
            input,
            next: first,
            location,
            flags: 0,
            moves: 0,
            start_bytes: 0,
            texts: [""; 7],
        })
    }

    fn has_text(&self, index: usize) -> bool {
        index < 4 || self.flags & (1 << (index - 1)) != 0
    }

    fn read(&mut self) -> io::Result<()> {
        [self.flags] = crate::read_bytes(&mut self.input)?;
        self.moves = read_length(&mut self.input)?;
        self.start_bytes = if self.flags & 4 != 0 {
            read_length(&mut self.input)?
        } else {
            0
        };
        for index in 0..self.texts.len() {
            if !self.has_text(index) {
                continue;
            }
            let length = usize::try_from(read_length(&mut self.input)?).map_err(|_| damaged())?;
            if let Some(length) = length.checked_sub(1) {
                let (bytes, rest) = self.input.split_at_checked(length).ok_or_else(damaged)?;
                self.texts[index] = str::from_utf8(bytes).map_err(|_| damaged())?;
                self.input = rest;
            }
        }
        self.next += 1;
        let Location {
            move_index, starts, ..
        } = &mut self.location;
        *move_index = move_index.checked_add(self.moves).ok_or_else(damaged)?;
        *starts = starts.checked_add(self.start_bytes).ok_or_else(damaged)?;
        Ok(())
    }

    /// Reuses the memory of the row, which holds the card of another game.
    fn copy_to(&self, row: &mut PgnGameRow) -> io::Result<Outcome> {
        let result = result_from_code(self.flags & 3)?;
        row.number = self.next;
        for (index, text) in [
            (0, &mut row.white),
            (1, &mut row.black),
            (2, &mut row.date),
            (3, &mut row.event),
        ] {
            text.clear();
            text.push_str(self.texts[index]);
        }
        row.result.clear();
        write!(row.result, "{result}").map_err(io::Error::other)?;
        for (index, text) in [
            (4, &mut row.eco),
            (5, &mut row.white_elo),
            (6, &mut row.black_elo),
        ] {
            if self.has_text(index) {
                let text = text.get_or_insert_default();
                text.clear();
                text.push_str(self.texts[index]);
            } else {
                *text = None;
            }
        }
        Ok(result)
    }
}

fn read_location(input: &mut &[u8]) -> io::Result<Location> {
    let mut offset = || crate::read_bytes(input).map(u64::from_le_bytes);
    Ok(Location {
        move_index: offset()?,
        starts: offset()?,
        tags: offset()?,
        annotations: offset()?,
    })
}

fn read_table(file: &mut impl Read, count: u64, checksum: u32) -> io::Result<Vec<u64>> {
    let mut bytes = Vec::new();
    file.take(count * 8).read_to_end(&mut bytes)?;
    if bytes.len() as u64 != count * 8 || crc32fast::hash(&bytes) != checksum {
        return Err(damaged());
    }
    let (numbers, _) = bytes.as_chunks();
    Ok(numbers
        .iter()
        .map(|number| u64::from_le_bytes(*number))
        .collect())
}

/// The stored code of the result, unless the game was played in other years.
fn result_within(
    packed: &[u16],
    game: u64,
    years: &RangeInclusive<u16>,
) -> io::Result<Option<usize>> {
    let packed = usize::try_from(game)
        .ok()
        .and_then(|game| packed.get(game))
        .ok_or_else(damaged)?;
    let year = packed & UNKNOWN_YEAR;
    Ok((year != UNKNOWN_YEAR && years.contains(&year)).then_some(usize::from(packed >> 14)))
}

/// Counts one more game with the stored code of its result.
fn add_result(counts: &mut [usize; 4], result: usize) {
    counts[0] += 1;
    if result != 0 {
        counts[result] += 1;
    }
}

#[cfg(test)]
mod tests {
    use std::error::Error;
    use std::num::{NonZeroU64, NonZeroUsize};
    use std::sync::atomic::Ordering;
    use std::{env, process, slice};

    use zobrist_core::game::{GameBuilder, Tag};

    use super::*;
    use crate::{DatabaseWriter, GameColumn, GameQuery, StagingDirectory};

    #[test]
    fn a_search_with_an_index_leaves_the_other_games_alone() -> Result<(), Box<dyn Error>> {
        let name = format!("zobrist-index-reads-{}", process::id());
        let directory = StagingDirectory::beside(&env::temp_dir().join(name))?;
        let path = directory.0.join("games");
        let play = |moves: &str| -> Result<GameBuilder, Box<dyn Error>> {
            let mut game = GameBuilder::new(Vec::new(), Chess::new());
            for san in moves.split_whitespace() {
                game.play(san.parse()?).map_err(|_| "Illegal move")?;
            }
            Ok(game)
        };
        let shuffle = "Nf3 Nf6 Ng1 Ng8 ".repeat(20);
        let common = play(&shuffle)?.finish(Outcome::Unknown);
        let rare = play(&format!("a3 h6 {shuffle}"))?.finish(Outcome::Unknown);
        let mut writer = DatabaseWriter::create(&path)?;
        for number in 0..2000 {
            writer.push(if number % 700 == 699 { &rare } else { &common })?;
        }
        for number in 0..200 {
            let tag = Tag {
                name: "Site".to_owned(),
                value: format!("{number:02000}"),
            };
            writer.push(&GameBuilder::new(vec![tag], Chess::new()).finish(Outcome::Unknown))?;
        }
        writer.finish()?;

        let mut database = Database::open(&path)?;
        let index = position_index_path(&path);
        database.write_position_index(&index, &PendingWrite::default())?;
        assert!(database.use_position_index(&index)?);
        let bytes_read = || database.indexes.bytes_read.load(Ordering::Relaxed);
        let search = |sources: &[Database], moves: &str| -> Result<usize, Box<dyn Error>> {
            let target = play(moves)?.position().clone();
            let page = NonZeroUsize::MIN;
            Ok(Database::compare_position(sources, &target, None, None, page)?.total)
        };

        let before = bytes_read();
        assert_eq!(search(slice::from_ref(&database), "Nf3 Nf6")?, 1998);
        let query = GameQuery {
            result: Some("*".to_owned()),
            sort: GameColumn::Date,
            ..GameQuery::default()
        };
        let page = Some(NonZeroUsize::MIN);
        assert_eq!(database.clone().query(&query, page)?.total, 2200);
        let list = database.clone().query(&GameQuery::default(), page)?;
        assert_eq!(list.rows.len(), 100);
        assert_eq!(bytes_read(), before);

        // One block of tag values has 32 of 2,000 bytes.
        let site = format!("{:02000}", 77);
        let game = database.clone().game(NonZeroU64::new(2078).unwrap())?;
        assert_eq!(game.unwrap().tags()[0].value, site);
        let opened = bytes_read() - before;
        assert!(opened < 150_000, "{opened} bytes read");
        assert!(database.parts[4].length > 400_000);

        let before = bytes_read();
        // The two games hold 328 bytes of moves, and a reader fetches 8 KiB for each part.
        assert_eq!(search(slice::from_ref(&database), "a3 h6")?, 2);
        let alone = bytes_read() - before;
        assert!(alone < 100_000, "{alone} bytes read");

        let before = bytes_read();
        assert_eq!(search(&[database.clone(), database.clone()], "a3 h6")?, 4);
        let together = bytes_read() - before;
        assert!(together < 200_000, "{together} bytes read");
        assert!(database.parts[1].length > 300_000);
        Ok(())
    }

    #[test]
    fn lengths_in_an_index_are_checked_before_memory_is_set_aside() -> Result<(), Box<dyn Error>> {
        let name = format!("zobrist-index-lengths-{}", process::id());
        let directory = StagingDirectory::beside(&env::temp_dir().join(name))?;
        let path = directory.0.join("games");
        let tag = |name: &str, value: &str| Tag {
            name: name.to_owned(),
            value: value.to_owned(),
        };
        let mut tags = vec![tag("White", "Anderssen, Adolf")];
        // One more tag value than the first entry of their table covers.
        tags.extend((0..VALUE_STRIDE).map(|number| tag("Note", &number.to_string())));
        let mut game = GameBuilder::new(tags, Chess::new());
        game.play("a3".parse()?).map_err(|_| "Illegal move")?;
        let target = game.position().clone();
        let game = game.finish(Outcome::Unknown);
        let mut writer = DatabaseWriter::create(&path)?;
        writer.push(&game)?;
        writer.finish()?;
        let index = position_index_path(&path);
        let mut database = Database::open(&path)?;
        database.write_position_index(&index, &PendingWrite::default())?;
        assert!(database.use_position_index(&index)?);
        let file = database.index.clone().ok_or("No index")?;
        let sound = fs::read(&index)?;
        let changed = |start: usize, end: usize, change: &dyn Fn(&mut [u8])| {
            let mut bytes = sound.clone();
            change(&mut bytes[start..end]);
            let checksum = crc32fast::hash(&bytes[start..end]).to_le_bytes();
            bytes[end..end + 4].copy_from_slice(&checksum);
            fs::write(&index, bytes)?;
            let mut database = Database::open(&path)?;
            let usable = database.use_position_index(&index)?;
            Ok::<_, Box<dyn Error>>(usable.then_some(database))
        };

        // The card starts behind four offsets with its flags and its number of moves, which here
        // takes in the start of the name. The nine bytes left of it follow as the name.
        let card = usize::try_from(file.blocks[0])?;
        let next = usize::try_from(file.blocks[1])? - 4;
        let database = changed(card, next, &|block| {
            block[33..41].copy_from_slice(&[0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x02]);
            block[41] = 10;
        })?
        .ok_or("Refused")?;
        let page = NonZeroUsize::MIN;
        let sources = slice::from_ref(&database);
        let found = Database::compare_position(sources, &target, None, None, page)?;
        assert_eq!(found.total, 1);
        assert_eq!(found.rows[0].row.white, "Anderssen, Adolf");

        // The second entry of the table of tag values says where the first 32 of them end.
        let values = usize::try_from(file.values_offset)?;
        let mut database = changed(values, values + 16, &|table| {
            table[8..].copy_from_slice(&(1_u64 << 50).to_le_bytes());
        })?
        .ok_or("Refused")?;
        let stored = database.game(NonZeroU64::MIN)?.ok_or("No game")?;
        assert_eq!(stored, game);

        // The footer holds the number of tag values. The table has two entries.
        let footer = usize::try_from(fs::metadata(&index)?.len())? - FOOTER;
        let refused = changed(footer, footer + FOOTER - 4, &|footer| {
            footer[108..116].copy_from_slice(&u64::MAX.to_le_bytes());
        })?;
        assert!(refused.is_none());
        Ok(())
    }

    #[test]
    fn a_list_of_games_out_of_order_is_still_searched() -> Result<(), Box<dyn Error>> {
        let name = format!("zobrist-index-order-{}", process::id());
        let directory = StagingDirectory::beside(&env::temp_dir().join(name))?;
        let path = directory.0.join("games");
        let game = GameBuilder::new(Vec::new(), Chess::new()).finish(Outcome::Unknown);
        let mut writer = DatabaseWriter::create(&path)?;
        for _ in 0..COMMON_GAMES {
            writer.push(&game)?;
        }
        writer.finish()?;
        let index = position_index_path(&path);
        let mut database = Database::open(&path)?;
        database.write_position_index(&index, &PendingWrite::default())?;
        assert!(database.use_position_index(&index)?);
        let file = database.index.clone().ok_or("No index")?;
        let Games::Common(list) = file.find(&Chess::new())? else {
            return Err("No list".into());
        };
        let mut bytes = fs::read(&index)?;
        let start = usize::try_from(list.games)?;
        let end = start + COMMON_GAMES * 5;
        // Swap the numbers of the first and the last game.
        for byte in 0..3 {
            bytes.swap(start + byte, end - 5 + byte);
        }
        let checksum = crc32fast::hash(&bytes[start..end]).to_le_bytes();
        bytes[end..end + 4].copy_from_slice(&checksum);
        fs::write(&index, bytes)?;
        assert!(database.use_position_index(&index)?);
        // Two sources make the search replay the games of the list one after the other.
        let sources = [database.clone(), database.clone()];
        let page = NonZeroUsize::MIN;
        let found = Database::compare_position(&sources, &Chess::new(), None, None, page)?;
        assert_eq!(found.total, 2 * COMMON_GAMES);
        Ok(())
    }

    #[test]
    fn an_index_that_lacks_added_games_leaves_the_other_tag_values_alone()
    -> Result<(), Box<dyn Error>> {
        let name = format!("zobrist-index-added-{}", process::id());
        let directory = StagingDirectory::beside(&env::temp_dir().join(name))?;
        let path = directory.0.join("games");
        let game = |site: String| {
            let name = "Site".to_owned();
            GameBuilder::new(vec![Tag { name, value: site }], Chess::new()).finish(Outcome::Unknown)
        };
        let mut writer = DatabaseWriter::create(&path)?;
        for number in 0..200 {
            writer.push(&game(format!("{number:02000}")))?;
        }
        writer.finish()?;
        let index = position_index_path(&path);
        Database::open(&path)?.write_position_index(&index, &PendingWrite::default())?;
        crate::append_database_game(&path, &game("Added".to_owned()))?;

        let mut database = Database::open(&path)?;
        let bytes_read = || database.indexes.bytes_read.load(Ordering::Relaxed);
        let before = bytes_read();
        assert!(database.clone().use_position_index(&index)?);
        let checked = bytes_read() - before;
        assert!(checked < 50_000, "{checked} bytes read");
        assert!(database.parts[4].length > 400_000);

        assert!(database.use_position_index(&index)?);
        let added = database.game(NonZeroU64::new(201).unwrap())?;
        assert_eq!(added.unwrap().tags()[0].value, "Added");
        Ok(())
    }
}
