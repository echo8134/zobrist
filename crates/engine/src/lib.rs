//! A local UCI engine and the lines it reports for the current board position.

mod game_analysis;

pub use game_analysis::{AnalysedGame, GameAnalyser, Mistake};

use std::collections::BTreeMap;
use std::io::{self, BufRead as _, BufReader, Read as _, Write as _};
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{self, Receiver, Sender, SyncSender};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use shakmaty::{CastlingMode, Chess, EnPassantMode, Position as _, fen::Fen, uci::UciMove};
use zobrist_core::game::Move;

/// The evaluation in the root side-to-move's perspective.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Score {
    /// Hundredths of a pawn.
    Centipawns(i32),
    /// Moves to mate. A negative value means the opponent delivers mate.
    Mate(i32),
}

/// A scored principal variation. The app replays the moves on its board.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Line {
    /// The engine's evaluation of this line.
    pub score: Score,
    /// Moves written in UCI coordinates, beginning at the search position.
    pub moves: Vec<String>,
}

/// The editor's UCI position and the castling rules used for its moves.
#[derive(Clone, PartialEq, Eq)]
pub struct Position {
    /// Full UCI position command, including the history to the current node.
    pub command: String,
    /// Nonstandard castling rights require the program's `UCI_Chess960` option.
    pub chess960: bool,
}

impl Position {
    /// The search for `position`, which these moves reached from the start of the game. The
    /// engine needs the moves too, to see repetitions.
    #[must_use]
    pub fn after(start: &Chess, moves: &[Move], position: &Chess) -> Self {
        let mode = start.castles().mode();
        let from = |position| Fen::from_position(position, EnPassantMode::Always);
        let fen = from(start);
        let mut command = if fen == Fen::default() {
            "position startpos".to_owned()
        } else {
            format!("position fen {fen}")
        };
        if !moves.is_empty() {
            command.push_str(" moves");
        }
        for played in moves {
            let Move::Legal(chess_move) = *played else {
                // PGN threat annotations can pass a turn. UCI game histories contain legal moves.
                command = format!("position fen {}", from(position));
                break;
            };
            command.push(' ');
            command.push_str(&UciMove::from_move(chess_move, mode).to_string());
        }
        Self {
            command,
            chess960: mode == CastlingMode::Chess960,
        }
    }
}

/// Number of principal variations requested for a position, from one to five.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct LineCount(u8);

impl TryFrom<u8> for LineCount {
    type Error = &'static str;

    fn try_from(value: u8) -> Result<Self, Self::Error> {
        match value {
            1..=5 => Ok(Self(value)),
            _ => Err("Choose between one and five engine lines."),
        }
    }
}

impl From<LineCount> for u8 {
    fn from(count: LineCount) -> Self {
        count.0
    }
}

/// Ranked lines and the effective settings for one board position.
#[derive(Debug, PartialEq, Eq)]
pub struct Snapshot {
    /// The position that owns these lines.
    pub revision: usize,
    /// The UCI name, or the executable name until the engine identifies itself.
    pub name: String,
    /// Most recent search depth in plies for this search.
    pub depth: Option<u32>,
    /// Most recent speed reported for this search.
    pub nodes_per_second: Option<u64>,
    /// Line count after applying the program's limit.
    pub line_count: LineCount,
    /// Largest line count available for this engine.
    pub maximum_lines: LineCount,
    /// The scored variations received so far, in rank order.
    pub lines: Vec<Line>,
}

struct Search {
    revision: usize,
    position: Position,
    line_count: LineCount,
}

struct Analysis {
    // Two changes can return to the same position and count before the worker wakes.
    search_number: usize,
    name: String,
    desired: Option<Search>,
    maximum_lines: LineCount,
    report: Result<Report, String>,
}

#[derive(Default)]
struct Report {
    depth: Option<u32>,
    nodes_per_second: Option<u64>,
    lines: BTreeMap<usize, Line>,
}

impl Analysis {
    fn target(&self) -> Option<(usize, LineCount)> {
        self.desired
            .as_ref()
            .map(|search| (search.revision, search.line_count.min(self.maximum_lines)))
    }

    fn new(path: &Path, revision: usize, position: Position, line_count: LineCount) -> Self {
        Self {
            search_number: 0,
            name: path
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned(),
            desired: Some(Search {
                revision,
                position,
                line_count,
            }),
            maximum_lines: LineCount(5),
            report: Ok(Report::default()),
        }
    }
}

enum Event {
    SearchChanged,
    Output(String),
    Disconnected,
}

struct Program {
    child: Child,
    events: SyncSender<Event>,
    receive: Receiver<Event>,
    write: Sender<String>,
}

/// Engines name authors and files in whatever encoding their system uses. Text that is not UTF-8
/// reads as Latin-1, as in a PGN file, because it must not end the analysis.
fn engine_text(line: Vec<u8>) -> String {
    String::from_utf8(line)
        .unwrap_or_else(|error| error.into_bytes().into_iter().map(char::from).collect())
}

impl Program {
    fn launch(path: &Path) -> io::Result<Self> {
        let mut command = Command::new(path);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt as _;

            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }
        let mut child = command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()?;
        let (Some(output), Some(mut input)) = (child.stdout.take(), child.stdin.take()) else {
            drop(child.kill());
            drop(child.wait());
            return Err(io::Error::other("Could not open the engine pipes."));
        };
        let (events, receive) = mpsc::sync_channel(16);
        let reader = events.clone();
        thread::spawn(move || {
            let mut output = BufReader::new(output);
            loop {
                // An executable without a newline must not grow a buffer without a limit.
                let mut line = Vec::new();
                let limit = 64 * 1024;
                match output.by_ref().take(limit).read_until(b'\n', &mut line) {
                    Ok(1..) if line.ends_with(b"\n") => {
                        if reader.send(Event::Output(engine_text(line))).is_err() {
                            return;
                        }
                    }
                    _ => break,
                }
            }
            drop(reader.send(Event::Disconnected));
        });
        let (write, commands) = mpsc::channel::<String>();
        let writer = events.clone();
        thread::spawn(move || {
            for command in commands {
                if writeln!(input, "{command}").is_err() {
                    drop(writer.send(Event::Disconnected));
                    break;
                }
            }
        });
        Ok(Self {
            child,
            events,
            receive,
            write,
        })
    }

    fn stop(&mut self, limit: Duration) {
        drop(self.write.send("quit".to_owned()));
        let deadline = Instant::now() + limit;
        while Instant::now() < deadline {
            if matches!(self.child.try_wait(), Ok(Some(_))) {
                return;
            }
            // An engine blocked on a full output pipe cannot read `quit`.
            drop(self.receive.recv_timeout(Duration::from_millis(5)));
        }
        drop(self.child.kill());
        drop(self.child.wait());
    }
}

impl Drop for Program {
    fn drop(&mut self) {
        if !matches!(self.child.try_wait(), Ok(Some(_))) {
            self.stop(Duration::from_millis(150));
        }
    }
}

/// The identity fields a program supplied during the UCI handshake.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Identity {
    /// The program name and version, when reported.
    pub name: Option<String>,
    /// The author or team, when reported.
    pub author: Option<String>,
}

/// One setting declared by a UCI program during identification.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EngineOption {
    /// The program's spelling of the option name.
    pub name: String,
    /// The UCI control type.
    pub kind: String,
    /// The declared default, with an empty string for a button or an empty field.
    pub initial: String,
    /// Smallest permitted integer, for a spin control.
    pub min: Option<i32>,
    /// Largest permitted integer, for a spin control.
    pub max: Option<i32>,
    /// Permitted values of a combo control.
    pub choices: Vec<String>,
    /// Why the option cannot be set in the settings editor.
    pub managed: Option<String>,
}

/// Check a local program's UCI handshake and readiness, then exit without a search.
pub fn test_engine(path: &Path) -> io::Result<Identity> {
    handshake(path, |_| {}).map(|(_, identity)| identity)
}

/// Read a program's advertised controls without setting any options or starting a search.
pub fn engine_options(path: &Path) -> io::Result<Vec<EngineOption>> {
    let mut options = Options::default();
    handshake(path, |line| options.observe(line))?;
    Ok(options.into_list())
}

fn handshake(path: &Path, mut observe: impl FnMut(&str)) -> io::Result<(Program, Identity)> {
    let program = Program::launch(path).map_err(|error| {
        io::Error::new(
            error.kind(),
            format!(
                "Could not start the engine. Check that the build works on this computer. {error}"
            ),
        )
    })?;
    let deadline = Instant::now() + Duration::from_secs(5);
    let timeout = || {
        io::Error::new(
            io::ErrorKind::TimedOut,
            "The program did not answer the UCI check in time.",
        )
    };
    let disconnected = || io::Error::other("The program closed before it completed the UCI check.");
    let send = |command: &str| {
        program
            .write
            .send(command.to_owned())
            .map_err(|_| disconnected())
    };
    let mut identity = Identity::default();
    let mut identified = false;
    send("uci")?;
    loop {
        let remaining = deadline
            .checked_duration_since(Instant::now())
            .ok_or_else(timeout)?;
        let Event::Output(line) = program
            .receive
            .recv_timeout(remaining)
            .map_err(|_| timeout())?
        else {
            return Err(disconnected());
        };
        match (identified, line.trim()) {
            (false, "uciok") => {
                identified = true;
                send("isready")?;
            }
            (true, "readyok") => return Ok((program, identity)),
            (false, _) => match identification(&line) {
                Some(("name", value)) => identity.name = Some(value),
                Some(("author", value)) => identity.author = Some(value),
                _ => observe(&line),
            },
            (true, _) => {}
        }
    }
}

fn identification(line: &str) -> Option<(&str, String)> {
    let mut words = line.split_ascii_whitespace();
    if words.next()? != "id" {
        return None;
    }
    let key = words.next()?;
    let text = words.collect::<Vec<_>>().join(" ");
    (!text.is_empty()).then_some((key, text))
}

/// One child process, from its UCI handshake until it is reaped.
pub struct Engine {
    analysis: Arc<Mutex<Analysis>>,
    events: SyncSender<Event>,
    worker: Option<JoinHandle<()>>,
}

impl Engine {
    /// Start an executable directly and begin the handshake in the background.
    /// `position` is a complete UCI position command from the editor.
    pub fn start(
        path: &Path,
        revision: usize,
        position: Position,
        line_count: LineCount,
    ) -> io::Result<Self> {
        Self::start_with_options(path, revision, position, line_count, BTreeMap::new())
    }

    /// Start analysis with overrides that still match this program's current UCI options.
    pub fn start_with_options(
        path: &Path,
        revision: usize,
        position: Position,
        line_count: LineCount,
        values: BTreeMap<String, String>,
    ) -> io::Result<Self> {
        let mut program = Program::launch(path)?;
        let events = program.events.clone();
        let analysis = Arc::new(Mutex::new(Analysis::new(
            path, revision, position, line_count,
        )));
        let shared = Arc::clone(&analysis);
        let worker = thread::spawn(move || {
            match run(&shared, &program.receive, &program.write, &values) {
                // A stopped engine can be briefly busy. A failed one keeps the short limit.
                Ok(()) => program.stop(Duration::from_secs(1)),
                Err(message) => lock(&shared).report = Err(message.to_owned()),
            }
        });
        Ok(Self {
            analysis,
            events,
            worker: Some(worker),
        })
    }

    /// Follow the newest position and immediately clear lines when its search changes.
    pub fn set_search(&mut self, revision: usize, position: Position, line_count: LineCount) {
        let mut analysis = lock(&self.analysis);
        let line_count = line_count.min(analysis.maximum_lines);
        if analysis.target().is_some_and(|(current, count)| {
            current > revision || (current, count) == (revision, line_count)
        }) {
            return;
        }
        analysis.search_number = analysis.search_number.strict_add(1);
        analysis.desired = Some(Search {
            revision,
            position,
            line_count,
        });
        if let Ok(report) = &mut analysis.report {
            *report = Report::default();
        }
        drop(self.events.try_send(Event::SearchChanged));
    }

    /// Read the latest scored lines, in rank order, and their position revision.
    pub fn snapshot(&self) -> Result<Snapshot, String> {
        let analysis = lock(&self.analysis);
        let (revision, line_count) = analysis.target().ok_or("Engine stopped.")?;
        let report = analysis.report.as_ref().map_err(Clone::clone)?;
        Ok(Snapshot {
            revision,
            name: analysis.name.clone(),
            depth: report.depth,
            nodes_per_second: report.nodes_per_second,
            line_count,
            maximum_lines: analysis.maximum_lines,
            lines: report.lines.values().cloned().collect(),
        })
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        lock(&self.analysis).desired = None;
        // A full queue already wakes the worker, which reads the newest request.
        drop(self.events.try_send(Event::SearchChanged));
        if let Some(worker) = self.worker.take() {
            drop(worker.join());
        }
    }
}

fn lock(analysis: &Mutex<Analysis>) -> MutexGuard<'_, Analysis> {
    analysis.lock().unwrap_or_else(PoisonError::into_inner)
}

#[derive(Clone, Copy)]
enum Phase {
    Configure,
    Start,
    Identify,
    Ready,
    Search(usize),
    Stop,
    Finished(usize),
}

fn run(
    analysis: &Mutex<Analysis>,
    receive: &Receiver<Event>,
    write: &Sender<String>,
    values: &BTreeMap<String, String>,
) -> Result<(), &'static str> {
    const DISCONNECTED: &str = "The engine disconnected.";
    const TIMED_OUT: &str = "The engine did not answer in time.";
    let send = |command: &str| write.send(command.to_owned()).map_err(|_| DISCONNECTED);
    let deadline = || Instant::now() + Duration::from_secs(5);
    let mut phase = Phase::Identify;
    let mut until = Some(deadline());
    let mut maximum_lines = LineCount(1);
    let mut line_count = LineCount(1);
    let mut supports_chess960 = false;
    let mut options = Options::default();
    let mut chess960 = false;
    send("uci")?;
    loop {
        {
            let analysis = lock(analysis);
            let Some(search) = &analysis.desired else {
                return Ok(());
            };
            let requested = search.line_count.min(analysis.maximum_lines);
            if let Phase::Search(number) = phase
                && number != analysis.search_number
            {
                send("stop")?;
                phase = Phase::Stop;
                until = Some(deadline());
            } else if let Phase::Finished(number) = phase
                && number != analysis.search_number
            {
                phase = Phase::Start;
            }
            if matches!(phase, Phase::Configure | Phase::Start) {
                if matches!(phase, Phase::Configure) || line_count != requested {
                    line_count = requested;
                    if maximum_lines.0 > 1 {
                        send(&format!("setoption name MultiPV value {}", line_count.0))?;
                    }
                } else if chess960 != search.position.chess960 {
                    if !supports_chess960 {
                        return Err("This engine does not support Chess960 castling.");
                    }
                    chess960 = search.position.chess960;
                    send(&format!("setoption name UCI_Chess960 value {chess960}"))?;
                } else {
                    send(&search.position.command)?;
                    send("go infinite")?;
                    phase = Phase::Search(analysis.search_number);
                    until = None;
                    continue;
                }
                send("isready")?;
                phase = Phase::Ready;
                until = Some(deadline());
            }
        }
        let event = match until {
            Some(end) => {
                let time = end
                    .checked_duration_since(Instant::now())
                    .ok_or(TIMED_OUT)?;
                receive.recv_timeout(time).map_err(|_| TIMED_OUT)?
            }
            None => receive.recv().map_err(|_| DISCONNECTED)?,
        };
        let line = match event {
            Event::Output(line) => line,
            Event::SearchChanged => continue,
            Event::Disconnected => return Err(DISCONNECTED),
        };
        let mut words = line.split_ascii_whitespace().peekable();
        match (phase, words.next()) {
            (Phase::Identify, Some("id")) => {
                if let Some(("name", name)) = identification(&line) {
                    lock(analysis).name = name;
                }
            }
            (Phase::Identify, Some("uciok")) => {
                (maximum_lines, supports_chess960) = options.board_controls();
                for command in options.commands(values) {
                    send(&command)?;
                }
                lock(analysis).maximum_lines = maximum_lines;
                phase = Phase::Configure;
            }
            (Phase::Identify, _) => options.observe(&line),
            (Phase::Ready, Some("readyok")) | (Phase::Stop, Some("bestmove")) => {
                phase = Phase::Start;
            }
            (Phase::Search(number), Some("bestmove")) => phase = Phase::Finished(number),
            (Phase::Search(number), Some("info")) => {
                let mut analysis = lock(analysis);
                if analysis.search_number == number
                    && let Ok(report) = &mut analysis.report
                {
                    report.update(words, usize::from(line_count.0));
                }
            }
            _ => {}
        }
    }
}

#[derive(Default)]
struct Options(BTreeMap<String, EngineOption>);

impl Options {
    fn observe(&mut self, line: &str) {
        if let Some(option) = EngineOption::parse(line) {
            self.0
                .entry(option.name.to_ascii_lowercase())
                .and_modify(|previous| {
                    previous.managed = Some("The engine declared this name more than once.".into());
                })
                .or_insert(option);
        }
    }

    fn into_list(self) -> Vec<EngineOption> {
        let mut options = self.0.into_values().collect::<Vec<_>>();
        options.sort_by_key(|option| match option.name.to_ascii_lowercase().as_str() {
            "threads" => 0,
            "hash" => 1,
            _ => 2,
        });
        options
    }

    fn board_controls(&self) -> (LineCount, bool) {
        let maximum = self
            .0
            .get("multipv")
            .filter(|option| option.min.is_some_and(|minimum| minimum <= 1))
            .and_then(|option| option.max)
            .unwrap_or(1)
            .clamp(1, 5);
        let supports_chess960 = self
            .0
            .get("uci_chess960")
            .is_some_and(|option| option.kind == "check");
        (
            LineCount(u8::try_from(maximum).unwrap_or(1)),
            supports_chess960,
        )
    }

    fn commands(&self, values: &BTreeMap<String, String>) -> Vec<String> {
        // An upgrade can drop a setting or narrow its range. Keep independent valid overrides.
        let mut commands = Vec::new();
        for (name, value) in values {
            if let Some(option) = self.0.get(&name.to_ascii_lowercase())
                && option.accepts(value)
                && value != &option.initial
                && unique_name(values, name)
            {
                let value = if value.is_empty() { "<empty>" } else { value };
                commands.push(format!("setoption name {} value {value}", option.name));
            }
        }
        commands
    }
}

fn unique_name(values: &BTreeMap<String, String>, name: &str) -> bool {
    values
        .keys()
        .filter(|key| key.eq_ignore_ascii_case(name))
        .nth(1)
        .is_none()
}

/// Reject a settings edit if any name is ambiguous, unsupported, managed or out of range.
pub fn validate_options(
    options: &[EngineOption],
    values: &BTreeMap<String, String>,
) -> io::Result<()> {
    for (name, value) in values {
        let mut matching = options
            .iter()
            .filter(|option| option.name.eq_ignore_ascii_case(name));
        let Some(option) = matching.next() else {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "The engine does not offer this setting.",
            ));
        };
        if !unique_name(values, name) || matching.next().is_some() || !option.accepts(value) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                format!("Invalid setting for {}.", option.name),
            ));
        }
    }
    Ok(())
}

impl EngineOption {
    /// Whether this value can be sent in a single UCI command for this control.
    #[must_use]
    pub fn accepts(&self, value: &str) -> bool {
        if self.managed.is_some()
            || value.chars().any(char::is_control)
            || value.trim() != value
            || self.name.len() + value.len() + "setoption name  value \n".len() > 64 * 1024
        {
            return false;
        }
        match self.kind.as_str() {
            "spin" => matches!((self.min, self.max, value.parse::<i32>()),
                (Some(min), Some(max), Ok(number)) if (min..=max).contains(&number)),
            "check" => matches!(value, "true" | "false"),
            "combo" => self.choices.iter().any(|choice| choice == value),
            "string" => {
                !value.contains("://") && !value.starts_with("//") && !value.starts_with("\\\\")
            }
            _ => false,
        }
    }

    fn parse(line: &str) -> Option<Self> {
        let line = line.trim_end_matches(['\r', '\n']);
        if line
            .chars()
            .any(|character| character.is_control() && character != '\t')
        {
            return None;
        }
        let words = line.split_ascii_whitespace().collect::<Vec<_>>();
        let [option, name, rest @ ..] = words.as_slice() else {
            return None;
        };
        if !option.eq_ignore_ascii_case("option") || !name.eq_ignore_ascii_case("name") {
            return None;
        }
        let marker = rest.windows(2).position(|pair| {
            pair[0].eq_ignore_ascii_case("type")
                && ["spin", "check", "string", "combo", "button"]
                    .iter()
                    .any(|kind| pair[1].eq_ignore_ascii_case(kind))
        })?;
        let (name, fields) = rest.split_at(marker);
        if name.is_empty() || name.iter().any(|word| word.eq_ignore_ascii_case("value")) {
            return None;
        }
        let [_, kind, fields @ ..] = fields else {
            return None;
        };
        let mut option = Self {
            name: name.join(" "),
            kind: kind.to_ascii_lowercase(),
            initial: String::new(),
            min: None,
            max: None,
            choices: Vec::new(),
            managed: None,
        };
        match option.kind.as_str() {
            "spin" => {
                let mut initial = None;
                for pair in fields.chunks(2) {
                    let [key, number] = pair else { return None };
                    let field = match key.to_ascii_lowercase().as_str() {
                        "default" => &mut initial,
                        "min" => &mut option.min,
                        "max" => &mut option.max,
                        _ => return None,
                    };
                    if field.replace(number.parse::<i32>().ok()?).is_some() {
                        return None;
                    }
                }
                let initial = initial?;
                if !(option.min?..=option.max?).contains(&initial) {
                    return None;
                }
                option.initial = initial.to_string();
            }
            "check" | "string" | "combo" => {
                let [default, rest @ ..] = fields else {
                    return None;
                };
                if !default.eq_ignore_ascii_case("default") {
                    return None;
                }
                let mut groups =
                    rest.split(|word| option.kind == "combo" && word.eq_ignore_ascii_case("var"));
                option.initial = groups.next()?.join(" ");
                if option.kind == "check" {
                    option.initial.make_ascii_lowercase();
                }
                if option.kind == "combo" {
                    option.choices = groups.map(|group| group.join(" ")).collect();
                    if option.choices.iter().any(String::is_empty) {
                        return None;
                    }
                }
                if option.kind == "string" && option.initial == "<empty>" {
                    option.initial.clear();
                }
                if option.kind != "string" && !option.accepts(&option.initial) {
                    return None;
                }
            }
            "button" if fields.is_empty() => {}
            _ => return None,
        }
        option.managed = option.managed_reason().map(str::to_owned);
        Some(option)
    }

    fn managed_reason(&self) -> Option<&'static str> {
        let normalize = |text: &str| text.to_ascii_lowercase().replace([' ', '_', '-'], "");
        let name = normalize(&self.name);
        let mentions = |terms: &[&str]| {
            let matches = |label: &str| terms.iter().any(|term| label.contains(term));
            matches(&name)
                || self
                    .choices
                    .iter()
                    .any(|choice| matches(&normalize(choice)))
        };
        if self.kind == "button" {
            return Some("One-time actions cannot be saved.");
        }
        if name == "multipv" {
            return Some("Choose the number of lines in the analysis pane.");
        }
        if name == "ponder" {
            return Some("Pondering is disabled during board analysis.");
        }
        if self.kind == "string" && name == "numapolicy" {
            return Some("Uses the engine's default NUMA policy.");
        }
        if mentions(&["variant", "chess960", "fischerandom", "fischerrandom"]) {
            return Some("The board determines the game rules.");
        }
        if name.starts_with("uci")
            && !matches!(name.as_str(), "ucilimitstrength" | "ucielo" | "ucishowwdl")
        {
            return Some("The app manages this UCI setting.");
        }
        if mentions(&[
            "online",
            "remote",
            "cloud",
            "server",
            "network",
            "http",
            "internet",
            "proxy",
            "url",
            "download",
            "endpoint",
            "webservice",
        ]) {
            return Some("Network services are unavailable during local analysis.");
        }
        None
    }
}

impl Report {
    fn update<'a>(
        &mut self,
        mut words: std::iter::Peekable<impl Iterator<Item = &'a str>>,
        line_count: usize,
    ) {
        let mut score = None;
        let mut rank = 1;
        let mut bound = false;
        while let Some(field) = words.next() {
            match field {
                "depth" => {
                    if let Some(depth) = words.peek().and_then(|value| value.parse().ok()) {
                        self.depth = Some(depth);
                    }
                }
                "nps" => {
                    if let Some(speed) = words.peek().and_then(|value| value.parse().ok()) {
                        self.nodes_per_second = Some(speed);
                    }
                }
                "score" => {
                    let kind = words.next();
                    let value = words.next().and_then(|value| value.parse().ok());
                    score = match kind {
                        Some("cp") => value.map(Score::Centipawns),
                        Some("mate") => value.map(Score::Mate),
                        _ => None,
                    };
                }
                "multipv" => {
                    rank = words
                        .next()
                        .and_then(|value| value.parse().ok())
                        .unwrap_or(0);
                }
                "lowerbound" | "upperbound" => bound = true,
                "string" => break,
                "pv" => {
                    if let Some(score) = score
                        && !bound
                        && (1..=line_count).contains(&rank)
                        && words.peek().is_some()
                    {
                        self.lines.insert(
                            rank,
                            Line {
                                score,
                                moves: words.map(str::to_owned).collect(),
                            },
                        );
                    }
                    break;
                }
                _ => {}
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // On Unix, another test forking as we write its sibling's script can inherit the
    // writable descriptor until exec and make the script temporarily unexecutable.
    // Hold this from writing a script until it has started, and to start any other program.
    #[cfg(unix)]
    static SCRIPT_START: Mutex<()> = Mutex::new(());

    #[test]
    fn searches_for_three_lines_and_collects_them_in_rank_order() {
        let analysis = Mutex::new(Analysis::new(
            Path::new("five-lines"),
            1,
            Position {
                command: "position startpos".into(),
                chess960: false,
            },
            LineCount(3),
        ));
        let (events, receive) = mpsc::channel();
        let (write, commands) = mpsc::channel();
        for answer in [
            "id name Engine A",
            "option name MultiPV type spin default 1 min 1 max 12",
            "uciok",
            "readyok",
            "info depth 30 seldepth 49 multipv 3 score cp 10 pv g1f3",
            "info multipv 1 score cp 30 nodes 100000000 nps 7555000 time 13236 pv e2e4",
            "info multipv 2 score cp 20 pv d2d4",
            "info string ignore depth 1 nps 1",
            "info depth -1 nps NaN",
        ] {
            events.send(Event::Output(answer.into())).unwrap();
        }
        events.send(Event::Disconnected).unwrap();
        assert_eq!(
            run(&analysis, &receive, &write, &BTreeMap::new()),
            Err("The engine disconnected.")
        );
        assert_eq!(
            commands.try_iter().collect::<Vec<_>>(),
            [
                "uci",
                "setoption name MultiPV value 3",
                "isready",
                "position startpos",
                "go infinite"
            ]
        );
        let analysis = lock(&analysis);
        assert_eq!(analysis.name, "Engine A");
        let report = analysis.report.as_ref().unwrap();
        assert_eq!(report.depth, Some(30));
        assert_eq!(report.nodes_per_second, Some(7_555_000));
        let moves: Vec<_> = report.lines.values().flat_map(|line| &line.moves).collect();
        assert_eq!(moves, ["e2e4", "d2d4", "g1f3"]);
    }

    #[test]
    fn returning_to_the_previous_line_count_restarts_the_search_after_its_rows_clear() {
        let position = Position {
            command: "position startpos".into(),
            chess960: false,
        };
        let analysis = Arc::new(Mutex::new(Analysis::new(
            Path::new("local"),
            1,
            position.clone(),
            LineCount(2),
        )));
        let (events, receive) = mpsc::sync_channel(16);
        let (write, commands) = mpsc::channel();
        let shared = Arc::clone(&analysis);
        let worker =
            thread::spawn(move || run(&shared, &receive, &write, &BTreeMap::new()).unwrap());
        let mut engine = Engine {
            analysis,
            events: events.clone(),
            worker: Some(worker),
        };
        let next = || commands.recv_timeout(Duration::from_secs(5)).unwrap();
        for answer in [
            "option name MultiPV type spin default 1 min 1 max 5",
            "uciok",
            "readyok",
        ] {
            events.send(Event::Output(answer.into())).unwrap();
        }
        while next() != "go infinite" {}

        let snapshot = engine.snapshot().unwrap();
        assert_eq!(snapshot.name, "local");
        assert_eq!(snapshot.depth, None);
        assert_eq!(snapshot.nodes_per_second, None);
        events
            .send(Event::Output("info depth 30 nps 7555000".into()))
            .unwrap();
        events
            .send(Event::Output("info score cp 17 pv e2e4".into()))
            .unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        while engine.snapshot().unwrap().lines.is_empty() {
            assert!(Instant::now() < deadline);
            thread::yield_now();
        }
        let snapshot = engine.snapshot().unwrap();
        assert_eq!(snapshot.depth, Some(30));
        assert_eq!(snapshot.nodes_per_second, Some(7_555_000));

        engine.set_search(1, position.clone(), LineCount(3));
        engine.set_search(1, position, LineCount(2));
        assert_eq!(next(), "stop");
        events
            .send(Event::Output(
                "info depth 31 nps 9000000 score cp 50 pv d2d4".into(),
            ))
            .unwrap();
        events.send(Event::Output("bestmove e2e4".into())).unwrap();
        assert_eq!(next(), "position startpos");
        assert_eq!(next(), "go infinite");
        let snapshot = engine.snapshot().unwrap();
        assert_eq!(snapshot.lines, []);
        assert_eq!(snapshot.depth, None);
        assert_eq!(snapshot.nodes_per_second, None);
    }

    #[test]
    fn reads_scored_lines_and_discards_bounds_and_unrequested_ranks() {
        let principal_variation = |info: &str, count| {
            let mut report = Report::default();
            report.update(info.split_ascii_whitespace().skip(1).peekable(), count);
            report.lines.pop_first()
        };
        assert_eq!(
            principal_variation("info score cp 34 pv e2e4 e7e5", 1),
            Some((
                1,
                Line {
                    score: Score::Centipawns(34),
                    moves: vec!["e2e4".into(), "e7e5".into()]
                }
            ))
        );
        assert_eq!(
            principal_variation("info depth 8 multipv 2 score mate -3 pv g3g2", 2),
            Some((
                2,
                Line {
                    score: Score::Mate(-3),
                    moves: vec!["g3g2".into()]
                }
            ))
        );
        assert_eq!(
            principal_variation("info score cp 27 upperbound pv e2e4", 2),
            None
        );
        assert_eq!(
            principal_variation("info string score cp 27 pv e2e4", 2),
            None
        );
        assert_eq!(
            principal_variation("info multipv 2 score cp 27 pv e2e4", 1),
            None
        );
    }

    #[test]
    fn enables_nonstandard_castling_before_sending_an_imported_position() {
        let fen = "position fen rbbqnknr/pppppppp/8/8/8/8/PPPPPPPP/RBBQNKNR w KQkq - 0 1";
        let analysis = Mutex::new(Analysis::new(
            Path::new("chess960"),
            1,
            Position {
                command: fen.into(),
                chess960: true,
            },
            LineCount(2),
        ));
        let (events, receive) = mpsc::channel();
        let (write, commands) = mpsc::channel();
        for answer in [
            "option name UCI_Chess960 type check default false",
            "uciok",
            "readyok",
            "readyok",
        ] {
            events.send(Event::Output(answer.into())).unwrap();
        }
        events.send(Event::Disconnected).unwrap();
        assert_eq!(
            run(&analysis, &receive, &write, &BTreeMap::new()),
            Err("The engine disconnected.")
        );
        assert_eq!(
            commands.try_iter().collect::<Vec<_>>(),
            [
                "uci",
                "isready",
                "setoption name UCI_Chess960 value true",
                "isready",
                fen,
                "go infinite",
            ]
        );
    }

    #[cfg(unix)]
    #[test]
    fn reports_a_stalled_handshake_and_reaps_the_unresponsive_program() -> io::Result<()> {
        use std::{env, fs, os::unix::fs::PermissionsExt as _, process};

        let starting = SCRIPT_START.lock().unwrap_or_else(PoisonError::into_inner);
        let directory = env::temp_dir().join(format!("zobrist-uci-timeout-{}", process::id()));
        fs::create_dir_all(&directory)?;
        let program = directory.join("unresponsive");
        fs::write(
            &program,
            "#!/bin/sh\necho \"$$\" > \"$0.pid\"\nwhile read -r command; do :; done\n",
        )?;
        fs::set_permissions(&program, fs::Permissions::from_mode(0o700))?;
        let start = Position {
            command: "position startpos".into(),
            chess960: false,
        };
        let mut engine = Engine::start(&program, 1, start.clone(), LineCount(2))?;
        drop(starting);
        engine.set_search(
            2,
            Position {
                command: "position startpos moves e2e4".into(),
                chess960: false,
            },
            LineCount(2),
        );
        engine.set_search(1, start, LineCount(2));
        assert_eq!(
            engine.snapshot(),
            Ok(Snapshot {
                revision: 2,
                name: "unresponsive".into(),
                depth: None,
                nodes_per_second: None,
                line_count: LineCount(2),
                maximum_lines: LineCount(5),
                lines: vec![]
            })
        );
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            if let Err(message) = engine.snapshot() {
                assert_eq!(message, "The engine did not answer in time.");
                break;
            }
            assert!(Instant::now() < deadline);
            thread::sleep(Duration::from_millis(10));
        }
        let pid = fs::read_to_string(program.with_extension("pid"))?;
        drop(engine);
        let _starting = SCRIPT_START.lock().unwrap_or_else(PoisonError::into_inner);
        let alive = Command::new("kill")
            .args(["-0", pid.trim()])
            .stderr(Stdio::null())
            .status()?;
        assert!(!alive.success());
        fs::remove_dir_all(directory)
    }

    #[cfg(unix)]
    #[test]
    fn an_engine_may_write_names_in_latin_1() -> io::Result<()> {
        use std::{env, fs, os::unix::fs::PermissionsExt as _, process};

        let _starting = SCRIPT_START.lock().unwrap_or_else(PoisonError::into_inner);
        let directory = env::temp_dir().join(format!("zobrist-uci-latin-1-{}", process::id()));
        fs::create_dir_all(&directory)?;
        let program = directory.join("engine");
        fs::write(
            &program,
            b"#!/bin/sh
echo 'id name Vog\xc3\xa9l'
echo 'id author J\xf6rg'
echo uciok
while read -r command; do echo readyok; done
",
        )?;
        fs::set_permissions(&program, fs::Permissions::from_mode(0o700))?;
        let identity = test_engine(&program)?;
        fs::remove_dir_all(directory)?;
        assert_eq!(identity.name.as_deref(), Some("Vogél"));
        assert_eq!(identity.author.as_deref(), Some("Jörg"));
        Ok(())
    }

    #[cfg(windows)]
    #[test]
    fn launches_the_engine_without_a_console_window() -> io::Result<()> {
        use std::{env, fs, process};

        let directory = env::temp_dir().join(format!("zobrist-console-{}", process::id()));
        fs::create_dir_all(&directory)?;
        let program = directory.join("engine.cmd");
        // Even a headless test runner can pass its console to the engine. Only the
        // batch file and its PowerShell child should share the windowless console.
        let probe = r#"
$ErrorActionPreference = 'Stop';
$console = Add-Type -PassThru -Name ConsoleProbe -MemberDefinition '
    [DllImport(\"kernel32.dll\")] public static extern IntPtr GetConsoleWindow();
    [DllImport(\"kernel32.dll\")] public static extern uint GetConsoleProcessList(uint[] ids, uint count);';
$count = $console::GetConsoleProcessList([uint32[]]::new(1), 1);
if ($console::GetConsoleWindow() -ne [IntPtr]::Zero) { 'id name window' }
elseif ($count -gt 2) { 'id name inherited' } else { 'id name windowless' }
"#
        .replace('\n', " ");
        fs::write(
            &program,
            format!(
                r#"@echo off
set /p command=
powershell.exe -NoProfile -NonInteractive -Command "{probe}"
echo uciok
set /p command=
echo readyok
set /p command=
"#
            ),
        )?;
        let identity = test_engine(&program)?;
        fs::remove_dir_all(directory)?;
        assert_eq!(identity.name.as_deref(), Some("windowless"));
        Ok(())
    }

    #[test]
    fn testing_a_program_that_never_answers_ends_with_a_uci_timeout() -> io::Result<()> {
        use std::{env, fs, process};

        #[cfg(unix)]
        let _starting = SCRIPT_START.lock().unwrap_or_else(PoisonError::into_inner);
        let directory = env::temp_dir().join(format!("zobrist-test-timeout-{}", process::id()));
        fs::create_dir_all(&directory)?;
        #[cfg(unix)]
        let program = {
            use std::os::unix::fs::PermissionsExt as _;
            let path = directory.join("silent");
            fs::write(&path, "#!/bin/sh\nwhile read -r command; do :; done\n")?;
            fs::set_permissions(&path, fs::Permissions::from_mode(0o700))?;
            path
        };
        #[cfg(windows)]
        let program = {
            let path = directory.join("silent.cmd");
            fs::write(
                &path,
                "@echo off\r\n:read\r\nset /p command=\r\ngoto read\r\n",
            )?;
            path
        };
        let failure = test_engine(&program).unwrap_err();
        assert_eq!(failure.kind(), io::ErrorKind::TimedOut);
        assert_eq!(
            failure.to_string(),
            "The program did not answer the UCI check in time."
        );
        fs::remove_dir_all(directory)
    }
}
