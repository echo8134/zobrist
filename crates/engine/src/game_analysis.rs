//! The evaluation of every position in a game, and what each side lost with its moves.

use std::collections::BTreeMap;
use std::io;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::RecvTimeoutError;
use std::time::{Duration, Instant};

use shakmaty::{Chess, Color, KnownOutcome, Outcome, Position as _};
use zobrist_core::comment::Evaluation;
use zobrist_core::editor::GameEditor;
use zobrist_core::game::{Game, Move};

use super::{Event, Options, Position, Program, Report, Score, handshake};

/// An engine program that evaluates whole games, one position after the other.
pub struct GameAnalyser {
    program: Program,
    thinking_time: Duration,
    /// Absent if the program cannot play Chess960, else whether it does so now.
    chess960: Option<bool>,
}

/// A game with an evaluation after each move of its main line.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AnalysedGame {
    /// The game. Everything but its evaluations is as it was before.
    pub game: Game,
    /// What White lost per move on average, in centipawns. Absent without a White move.
    pub white_loss: Option<u32>,
    /// What Black lost per move on average, in centipawns. Absent without a Black move.
    pub black_loss: Option<u32>,
}

impl GameAnalyser {
    /// Starts an engine that thinks for this long about each position. Overrides that no longer
    /// match its options are left out.
    pub fn start(
        path: &Path,
        values: &BTreeMap<String, String>,
        thinking_time: Duration,
    ) -> io::Result<Self> {
        let mut options = Options::default();
        let (program, _) = handshake(path, |line| options.observe(line))?;
        let (_, supports_chess960) = options.board_controls();
        let analyser = Self {
            program,
            thinking_time,
            chess960: supports_chess960.then_some(false),
        };
        for command in options.commands(values) {
            analyser.send(&command)?;
        }
        Ok(analyser)
    }

    /// Evaluates the main line and tells `on_position` after each of its positions. The final
    /// position of a finished game needs no engine. Answers nothing once `stop` is set, even
    /// during a search, and the program is then of no more use.
    pub fn analyse(
        &mut self,
        game: Game,
        stop: &AtomicBool,
        mut on_position: impl FnMut(),
    ) -> io::Result<Option<AnalysedGame>> {
        // An evaluation must not depend on the games before this one.
        self.send("ucinewgame")?;
        let mut position = game.start_position().clone();
        let mut moves = Vec::new();
        let mut evaluations = Vec::new();
        let mut losses = [Vec::new(), Vec::new()];
        let mut before = None;
        for step in game.steps() {
            let earlier = match before {
                Some(earlier) => earlier,
                None => {
                    let Some(start) = self.evaluate(&game, &moves, &position, stop)? else {
                        return Ok(None);
                    };
                    on_position();
                    start
                }
            };
            let played = step.node().played();
            let side = position.turn();
            moves.push(played);
            position = step.position_after();
            let Some(later) = self.evaluate(&game, &moves, &position, stop)? else {
                return Ok(None);
            };
            on_position();
            if let Move::Legal(_) = played {
                let change = earlier.worth() - later.worth();
                let loss = side.fold_wb(change, -change).max(0).unsigned_abs();
                losses[side.fold_wb(0, 1)].push(loss);
            }
            evaluations.push(later.recorded());
            before = Some(later);
        }
        let [white_loss, black_loss] = losses.map(|losses| average(&losses));
        let mut editor = GameEditor::new(game);
        editor.record_evaluations(&evaluations);
        Ok(Some(AnalysedGame {
            game: editor.into_game(),
            white_loss,
            black_loss,
        }))
    }

    fn evaluate(
        &mut self,
        game: &Game,
        moves: &[Move],
        position: &Chess,
        stop: &AtomicBool,
    ) -> io::Result<Option<Verdict>> {
        if stop.load(Ordering::Acquire) {
            return Ok(None);
        }
        if let Outcome::Known(outcome) = position.outcome() {
            return Ok(Some(match outcome {
                KnownOutcome::Decisive { winner } => Verdict::Mated { winner },
                KnownOutcome::Draw => Verdict::Open(Evaluation::Centipawns(0)),
            }));
        }
        let search = Position::after(game.start_position(), moves, position);
        if self.chess960.unwrap_or(false) != search.chess960 {
            if self.chess960.is_none() {
                return Err(io::Error::new(
                    io::ErrorKind::Unsupported,
                    "This engine does not support Chess960 castling.",
                ));
            }
            self.send(&format!(
                "setoption name UCI_Chess960 value {}",
                search.chess960
            ))?;
            self.chess960 = Some(search.chess960);
        }
        self.send("isready")?;
        if !self.wait_for("readyok", Duration::ZERO, stop, |_| ())? {
            return Ok(None);
        }
        self.send(&search.command)?;
        self.send(&format!("go movetime {}", self.thinking_time.as_millis()))?;
        let mut report = Report::default();
        let answered = self.wait_for("bestmove", self.thinking_time, stop, |line| {
            let mut words = line.split_ascii_whitespace().peekable();
            if words.next() == Some("info") {
                report.update(words, 1);
            }
        })?;
        if !answered {
            return Ok(None);
        }
        let line = report.lines.first_key_value().ok_or_else(|| {
            io::Error::other(format!(
                "The engine gave no evaluation for “{}”.",
                search.command
            ))
        })?;
        let white = |value: i32| position.turn().fold_wb(value, value.saturating_neg());
        Ok(Some(Verdict::Open(match line.1.score {
            Score::Centipawns(value) => Evaluation::Centipawns(white(value)),
            Score::Mate(moves) => Evaluation::Mate(white(moves)),
        })))
    }

    fn send(&self, command: &str) -> io::Result<()> {
        self.program
            .write
            .send(command.to_owned())
            .map_err(|_| disconnected())
    }

    /// Reads until an answer that starts with this word. An engine may take longer than
    /// `expected`, but not for ever. Returns false if `stop` was set before the answer.
    fn wait_for(
        &self,
        answer: &str,
        expected: Duration,
        stop: &AtomicBool,
        mut read: impl FnMut(&str),
    ) -> io::Result<bool> {
        const STOP_CHECK: Duration = Duration::from_millis(50);
        let deadline = Instant::now() + expected + Duration::from_secs(5);
        while !stop.load(Ordering::Acquire) {
            let remaining = deadline
                .checked_duration_since(Instant::now())
                .ok_or_else(|| {
                    io::Error::new(
                        io::ErrorKind::TimedOut,
                        "The engine did not answer in time.",
                    )
                })?;
            match self.program.receive.recv_timeout(remaining.min(STOP_CHECK)) {
                Ok(Event::Output(line)) if line.split_ascii_whitespace().next() == Some(answer) => {
                    return Ok(true);
                }
                Ok(Event::Output(line)) => read(&line),
                Ok(Event::SearchChanged) | Err(RecvTimeoutError::Timeout) => {}
                Ok(Event::Disconnected) | Err(RecvTimeoutError::Disconnected) => {
                    return Err(disconnected());
                }
            }
        }
        Ok(false)
    }
}

#[derive(Clone, Copy)]
enum Verdict {
    Mated { winner: Color },
    Open(Evaluation),
}

impl Verdict {
    /// Centipawns for White, at most ten pawns either way. Without the limit one blunder in a
    /// decided game would hide every other move.
    fn worth(self) -> i32 {
        const LIMIT: i32 = 1000;
        match self {
            Self::Open(Evaluation::Centipawns(value)) => value.clamp(-LIMIT, LIMIT),
            Self::Open(Evaluation::Mate(moves)) => LIMIT * moves.signum(),
            Self::Mated { winner } => winner.fold_wb(LIMIT, -LIMIT),
        }
    }

    /// The board shows a mate, and `[%eval]` has no value for it.
    fn recorded(self) -> Option<Evaluation> {
        match self {
            Self::Open(evaluation) => Some(evaluation),
            Self::Mated { .. } => None,
        }
    }
}

fn average(losses: &[u32]) -> Option<u32> {
    let count = u32::try_from(losses.len()).ok()?;
    // Each loss is at most 2000, so a sum could only overflow after two million moves.
    let sum = losses.iter().sum::<u32>();
    (sum + count / 2).checked_div(count)
}

fn disconnected() -> io::Error {
    io::Error::other("The engine disconnected.")
}
