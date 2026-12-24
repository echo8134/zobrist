//! Run with `cargo run --release --locked -p zobrist-store --example position_walk --`.
//! Use `--prepared` to measure the large read-only index in memory, or `--indexed` to write the
//! index file beside the collection and measure searches with it.
//! Options are `--games N` for the size of the generated collection, `--sessions N`,
//! `--laps N` and `--file DATABASE` to read an existing collection instead.
//!
//! Each session opens a fresh handle, prepares it with one query and walks an opening. The
//! first lap asks for positions the handle has not seen. Later laps repeat them. Every answer
//! is compared with a replay of all games through the game reader. The OS file cache is warm.
//! Samples and then statistics are written as CSV, without game details or paths. The 95th
//! percentile needs 20 samples. Failed samples are counted, never timed.

use std::collections::BTreeMap;
use std::error::Error;
use std::io::{self, Write};
use std::num::{NonZeroU64, NonZeroUsize};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use std::{env, fs, process, slice, thread};

use shakmaty::{Chess, Color, KnownOutcome, Outcome, Position, san::San, uci::UciMove};
use zobrist_core::game::{Game, GameBuilder, Step, Tag};
use zobrist_store::{
    ComparisonMove, Database, DatabaseMove, DatabaseWriter, GameQuery, OpenError, PendingWrite,
    PgnGameRow, PositionComparison, position_index_path,
};

type Result<T> = std::result::Result<T, Box<dyn Error>>;

const PAGE_SIZE: usize = 100;
const LAST_PAGE: usize = 10;
const DEEP_PLY: usize = 30;

const START: usize = 0;
const E4: usize = 1;
const E5: usize = 2;
const NF3: usize = 3;
const NC6: usize = 4;
const UNCOMMON: usize = 5;
const RARE: usize = 6;
const ABSENT: usize = 7;
const DEEP: usize = 8;

const RARE_LINE: &str = "a3 h6 a4 h5 a5 h4 a6 h3";

/// The lines to the target positions, in the order of the constants above. The deep target
/// comes from a game in the collection.
const LINES: [&str; DEEP] = [
    "",
    "e4",
    "e4 e5",
    "e4 e5 Nf3",
    "e4 e5 Nf3 Nc6",
    "d4 d5 c4 e6 Nc3",
    RARE_LINE,
    "h4 a5 h5 a4 h6 a3",
];

/// Openings of the generated games with their share in percent.
const BOOK: [(u64, &str); 8] = [
    (30, "e4 e5 Nf3 Nc6"),
    (4, "e4 e5 Nc3"),
    (16, "e4 c5"),
    (2, "Nf3 Nc6 e4 e5"),
    (5, "d4 d5 c4 e6 Nc3"),
    (25, "d4 Nf6"),
    (8, "c4"),
    (10, "Nf3 d5"),
];

const WALK: [(&str, usize, usize); 13] = [
    ("walk_e4", E4, 1),
    ("walk_e5", E5, 1),
    ("walk_nf3", NF3, 1),
    ("walk_nc6", NC6, 1),
    ("back_nf3", NF3, 1),
    ("back_e4", E4, 1),
    ("back_start", START, 1),
    ("jump_uncommon", UNCOMMON, 1),
    ("jump_rare", RARE, 1),
    ("jump_deep", DEEP, 1),
    ("jump_absent", ABSENT, 1),
    ("page_2_nc6", NC6, 2),
    ("page_10_e4", E4, LAST_PAGE),
];

struct ExpectedGame {
    row: PgnGameRow,
    ply: usize,
    san: Option<String>,
}

/// A position and its answer according to the game reader.
struct Target {
    position: Chess,
    planted: usize,
    last_game: u64,
    total: usize,
    moves: Vec<ComparisonMove>,
    games: Vec<ExpectedGame>,
}

impl Target {
    fn new(position: Chess) -> Self {
        Self {
            position,
            planted: 0,
            last_game: 0,
            total: 0,
            moves: Vec::new(),
            games: Vec::new(),
        }
    }

    fn add(&mut self, number: u64, game: &Game, ply: usize, step: Option<&Step<'_>>) {
        self.last_game = number;
        self.total += 1;
        let san = step.map(|step| step.notation().to_string());
        if self.games.len() < LAST_PAGE * PAGE_SIZE {
            self.games.push(ExpectedGame {
                row: PgnGameRow::new(number, game),
                ply,
                san: san.clone(),
            });
        }
        let (Some(step), Some(san)) = (step, san) else {
            return;
        };
        let played = step.node().played();
        let known = self.moves.iter().position(|row| row.played == played);
        let index = known.unwrap_or(self.moves.len());
        if known.is_none() {
            self.moves.push(ComparisonMove {
                played,
                san: san.clone(),
                cells: vec![Some(DatabaseMove {
                    san,
                    ..DatabaseMove::default()
                })],
            });
        }
        for counts in self.moves[index].cells.iter_mut().flatten() {
            counts.games += 1;
            match game.result() {
                Outcome::Known(KnownOutcome::Decisive {
                    winner: Color::White,
                }) => counts.white_wins += 1,
                Outcome::Known(KnownOutcome::Decisive {
                    winner: Color::Black,
                }) => counts.black_wins += 1,
                Outcome::Known(KnownOutcome::Draw) => counts.draws += 1,
                Outcome::Unknown => {}
            }
        }
    }

    fn matches(&self, found: &PositionComparison, page: usize) -> bool {
        let games = self.games.iter().skip((page - 1) * PAGE_SIZE);
        found.total == self.total
            && found.moves == self.moves
            && found.rows.len() == games.len().min(PAGE_SIZE)
            && found.rows.iter().zip(games).all(|(found, expected)| {
                found.row == expected.row
                    && found.origins == [(0, expected.row.number)]
                    && found.ply == expected.ply
                    && found.san == expected.san
            })
    }

    fn check(
        &self,
        found: &std::result::Result<PositionComparison, OpenError>,
        page: usize,
    ) -> Answer {
        match found {
            Ok(found) => Answer {
                expected: self.total,
                actual: Some(found.total),
                correct: self.matches(found, page),
            },
            Err(_) => Answer {
                expected: self.total,
                actual: None,
                correct: false,
            },
        }
    }
}

/// Replays every game once and collects the answers for all targets.
fn replay(database: &mut Database, targets: &mut [Target]) -> Result<()> {
    for (number, game) in (1..).zip(database.games()?) {
        let game = game?;
        let mut last = None;
        let mut plies = 0;
        for step in game.steps() {
            for target in &mut *targets {
                if target.last_game != number && target.position == *step.position_before() {
                    target.add(number, &game, plies, Some(&step));
                }
            }
            plies += 1;
            last = Some(step);
        }
        let end = last.map_or_else(
            || game.start_position().clone(),
            |step| step.position_after(),
        );
        for target in &mut *targets {
            if target.last_game != number && target.position == end {
                target.add(number, &game, plies, None);
            }
        }
    }
    for target in targets {
        let games = |row: &ComparisonMove| row.cells.iter().flatten().map(|cell| cell.games).sum();
        target.moves.sort_by(|a, b| {
            let (first, second): (usize, usize) = (games(a), games(b));
            second.cmp(&first).then_with(|| a.san.cmp(&b.san))
        });
    }
    Ok(())
}

/// The splitmix64 generator, so that every run builds the same collection.
struct Random(u64);

impl Random {
    fn below(&mut self, limit: u64) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut value = self.0;
        value = (value ^ (value >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        value = (value ^ (value >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        (value ^ (value >> 31)) % limit
    }
}

fn opening(index: u64) -> &'static str {
    if index % 5000 == 17 {
        return RARE_LINE;
    }
    let mut share = index * 37 % 100;
    for (percent, line) in BOOK {
        if share < percent {
            return line;
        }
        share -= percent;
    }
    ""
}

/// Writes games that follow the book and then play random legal moves, 80 plies on average.
fn generate(path: &Path, games: u64, targets: &mut [Target]) -> Result<()> {
    let mut random = Random(342);
    let mut writer = DatabaseWriter::create(path)?;
    for index in 0..games {
        let tags = [
            ("Event", format!("Event {}", random.below(500))),
            ("Site", format!("Site {}", random.below(200))),
            ("Date", format!("{}.??.??", 1990 + random.below(36))),
            ("Round", (1 + random.below(11)).to_string()),
            ("White", format!("Player {}", random.below(5000))),
            ("Black", format!("Player {}", random.below(5000))),
            ("WhiteElo", (1800 + random.below(1000)).to_string()),
            ("BlackElo", (1800 + random.below(1000)).to_string()),
            ("ECO", format!("A{:02}", random.below(100))),
        ];
        let tags = tags.map(|(name, value)| Tag {
            name: name.to_owned(),
            value,
        });
        let mut game = GameBuilder::new(tags.into(), Chess::new());
        targets[START].planted += 1;
        let line = opening(index);
        for san in line.split_whitespace() {
            game.play(san.parse::<San>()?)
                .map_err(|_| "Illegal opening")?;
            for target in &mut *targets {
                target.planted += usize::from(target.position == *game.position());
            }
        }
        for _ in line.split_whitespace().count()..usize::try_from(40 + random.below(81))? {
            let moves = game.position().legal_moves();
            if moves.is_empty() {
                break;
            }
            let chosen = moves[usize::try_from(random.below(moves.len() as u64))?];
            game.play_uci(UciMove::from_chess960(chosen))
                .map_err(|_| "Illegal move")?;
        }
        let result = match random.below(10) {
            0..4 => KnownOutcome::Decisive {
                winner: Color::White,
            }
            .into(),
            4..7 => KnownOutcome::Draw.into(),
            7..9 => KnownOutcome::Decisive {
                winner: Color::Black,
            }
            .into(),
            _ => Outcome::Unknown,
        };
        writer.push(&game.finish(result))?;
    }
    writer.finish()?;
    Ok(())
}

struct Answer {
    expected: usize,
    actual: Option<usize>,
    correct: bool,
}

#[derive(Default)]
struct Statistics {
    times: Vec<Duration>,
    failures: usize,
}

fn milliseconds(time: Duration) -> String {
    format!("{:.3}", time.as_secs_f64() * 1000.0)
}

struct Report {
    games: u64,
    session: usize,
    statistics: BTreeMap<(&'static str, &'static str), Statistics>,
}

impl Report {
    fn add(
        &mut self,
        scenario: &'static str,
        state: &'static str,
        elapsed: Duration,
        answer: &Answer,
    ) -> io::Result<()> {
        let statistics = self.statistics.entry((scenario, state)).or_default();
        let outcome = if answer.correct {
            statistics.times.push(elapsed);
            "correct"
        } else {
            statistics.failures += 1;
            if answer.actual.is_some() {
                "mismatch"
            } else {
                "error"
            }
        };
        writeln!(
            io::stdout(),
            "{},{scenario},{},{state},{},{},{},{outcome}",
            self.session,
            self.games,
            milliseconds(elapsed),
            answer.expected,
            answer
                .actual
                .map_or_else(String::new, |count| count.to_string()),
        )
    }

    fn summarize(&mut self) -> Result<()> {
        let mut failures = 0;
        writeln!(
            io::stdout(),
            "\nscenario,games,state,samples,failures,median_ms,p95_ms"
        )?;
        for ((scenario, state), statistics) in &mut self.statistics {
            let times = &mut statistics.times;
            times.sort_unstable();
            let rank = |percent: usize| {
                times
                    .get((times.len() * percent).div_ceil(100).saturating_sub(1))
                    .map_or_else(String::new, |time| milliseconds(*time))
            };
            let tail = if times.len() < 20 {
                String::new()
            } else {
                rank(95)
            };
            writeln!(
                io::stdout(),
                "{scenario},{},{state},{},{},{},{tail}",
                self.games,
                times.len(),
                statistics.failures,
                rank(50),
            )?;
            failures += statistics.failures;
        }
        if failures > 0 {
            return Err(format!("{failures} samples failed").into());
        }
        Ok(())
    }

    /// Opens a fresh handle, prepares it and walks through the targets.
    fn walk(&mut self, path: &Path, targets: &[Target], laps: usize, index: Index) -> Result<()> {
        let count = usize::try_from(self.games)?;
        let start = Instant::now();
        let opened = match index {
            Index::Prepared => Database::open_for_position_search(path),
            Index::None => Database::open(path),
            Index::File => Database::open(path).and_then(|mut database| {
                if database.use_position_index(&position_index_path(path))? {
                    Ok(database)
                } else {
                    Err(OpenError::Damaged)
                }
            }),
        };
        let elapsed = start.elapsed();
        let actual = match &opened {
            Ok(database) => Some(usize::try_from(database.game_count())?),
            Err(_) => None,
        };
        let answer = Answer {
            expected: count,
            actual,
            correct: actual == Some(count),
        };
        self.add("open", "prepare", elapsed, &answer)?;
        let Ok(database) = opened else {
            return Ok(());
        };

        self.search(&database, "first_query", "first", &targets[START], 1)?;
        let mut seen = [false; DEEP + 1];
        seen[START] = true;
        for _ in 0..laps {
            for (scenario, target, page) in WALK {
                let state = if seen[target] { "repeat" } else { "new" };
                seen[target] = true;
                self.search(&database, scenario, state, &targets[target], page)?;
            }
            self.last_position_wins(&database, targets)?;
        }

        // The first header page reads the games and tags of the whole collection, without
        // moves. Every search of a common position repeats that work.
        let start = Instant::now();
        let list = database
            .clone()
            .query(&GameQuery::default(), Some(NonZeroUsize::MIN));
        let elapsed = start.elapsed();
        let actual = list.ok().map(|list| list.total);
        let answer = Answer {
            expected: count,
            actual,
            correct: actual == Some(count),
        };
        self.add("header_pass", "first", elapsed, &answer)?;
        Ok(())
    }

    fn search(
        &mut self,
        database: &Database,
        scenario: &'static str,
        state: &'static str,
        target: &Target,
        page: usize,
    ) -> Result<()> {
        let requested = NonZeroUsize::new(page).ok_or("Pages start at one")?;
        let start = Instant::now();
        let found = compare(database, target, requested);
        let elapsed = start.elapsed();
        self.add(scenario, state, elapsed, &target.check(&found, page))?;
        Ok(())
    }

    /// Four quick moves of which only the last position still matters. Times the wait for its
    /// answer when the searches run in turn and when all run at once.
    fn last_position_wins(&mut self, database: &Database, targets: &[Target]) -> Result<()> {
        let walk = [E4, E5, NF3, NC6].map(|index| &targets[index]);
        let first = NonZeroUsize::MIN;

        let start = Instant::now();
        let queued = walk.map(|target| compare(database, target, first));
        let queued_time = start.elapsed();

        let [earlier @ .., last] = walk;
        let (together, together_time) = thread::scope(|scope| {
            let obsolete = earlier.map(|target| scope.spawn(|| compare(database, target, first)));
            let start = Instant::now();
            let wanted = compare(database, last, first);
            let elapsed = start.elapsed();
            let mut answers = Vec::from(obsolete.map(thread::ScopedJoinHandle::join));
            answers.push(Ok(wanted));
            (answers, elapsed)
        });

        let queued: Vec<thread::Result<_>> = queued.map(Ok).into();
        for (scenario, answers, elapsed) in [
            ("last_after_queue", queued, queued_time),
            ("last_among_concurrent", together, together_time),
        ] {
            let mut answer = Answer {
                expected: last.total,
                actual: None,
                correct: true,
            };
            for (target, found) in walk.iter().zip(answers) {
                let checked = found.ok().map(|found| target.check(&found, 1));
                answer.correct &= checked.as_ref().is_some_and(|checked| checked.correct);
                answer.actual = checked.and_then(|checked| checked.actual);
            }
            self.add(scenario, "repeat", elapsed, &answer)?;
        }
        Ok(())
    }
}

fn compare(
    database: &Database,
    target: &Target,
    page: NonZeroUsize,
) -> std::result::Result<PositionComparison, OpenError> {
    let sources = slice::from_ref(database);
    Database::compare_position(sources, &target.position, None, None, page)
}

struct Directory(PathBuf);

impl Drop for Directory {
    fn drop(&mut self) {
        let path = self.0.join("generated.zobrist");
        fs::remove_file(position_index_path(&path)).ok();
        fs::remove_file(path).ok();
        fs::remove_dir(&self.0).ok();
    }
}

#[derive(Clone, Copy)]
enum Index {
    None,
    Prepared,
    File,
}

struct Options {
    index: Index,
    games: u64,
    sessions: usize,
    laps: usize,
    file: Option<PathBuf>,
}

impl Options {
    fn parse() -> Result<Self> {
        let mut options = Self {
            index: Index::None,
            games: 100_000,
            sessions: 20,
            laps: 1,
            file: None,
        };
        let mut arguments = env::args_os().skip(1);
        while let Some(name) = arguments.next() {
            if name == "--prepared" || name == "--indexed" {
                options.index = if name == "--indexed" {
                    Index::File
                } else {
                    Index::Prepared
                };
                continue;
            }
            let value = arguments.next().ok_or("Every option needs a value")?;
            let number = || value.to_str().unwrap_or_default().parse::<NonZeroUsize>();
            match name.to_str() {
                Some("--games") => options.games = u64::try_from(number()?.get())?,
                Some("--sessions") => options.sessions = number()?.get(),
                Some("--laps") => options.laps = number()?.get(),
                Some("--file") => options.file = Some(value.into()),
                _ => {
                    return Err(
                        "Options are --prepared, --indexed, --games, --sessions, --laps and --file"
                            .into(),
                    );
                }
            }
        }
        Ok(options)
    }
}

fn main() -> Result<()> {
    let options = Options::parse()?;
    let mut targets = Vec::new();
    for line in LINES {
        let mut position = Chess::new();
        for san in line.split_whitespace() {
            position.play_unchecked(san.parse::<San>()?.to_move(&position)?);
        }
        targets.push(Target::new(position));
    }

    let directory;
    let path = if let Some(path) = options.file {
        path
    } else {
        let temporary = env::temp_dir().join(format!("zobrist-walk-{}", process::id()));
        fs::create_dir(&temporary)?;
        directory = Directory(temporary);
        let path = directory.0.join("generated.zobrist");
        generate(&path, options.games, &mut targets)?;
        path
    };

    let mut database = Database::open(&path)?;
    let games = database.game_count();
    let middle = NonZeroU64::new(games / 2 + 1).ok_or("Choose a collection with games")?;
    let game = database
        .game(middle)?
        .ok_or("Choose a collection with games")?;
    let deep = game.steps().take(DEEP_PLY + 1).last();
    let deep = deep.map_or_else(Chess::new, |step| step.position_before().clone());
    targets.push(Target::new(deep));
    replay(&mut database, &mut targets)?;
    if matches!(options.index, Index::File) {
        let task = PendingWrite::default();
        database.write_position_index(&position_index_path(&path), &task)?;
        task.finish();
    }
    drop(database);
    if targets.iter().any(|target| target.total < target.planted) {
        return Err("The generated collection lacks planted positions".into());
    }

    let mut report = Report {
        games,
        session: 0,
        statistics: BTreeMap::new(),
    };
    writeln!(
        io::stdout(),
        "session,scenario,games,state,milliseconds,expected,actual,outcome"
    )?;
    for session in 1..=options.sessions {
        report.session = session;
        report.walk(&path, &targets, options.laps, options.index)?;
    }
    report.summarize()
}
