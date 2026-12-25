//! The open games and the board analysis of the web client. The page runs the engine in a worker and only carries its
//! lines here and the commands back.

mod cloud;
mod games;
mod stored;

pub use cloud::{CloudMove, cloud_move, reaches_position};
pub use games::{BrowserGame, describe_position};
pub use stored::saved_game;

use shakmaty::{Chess, Position as _};
use wasm_bindgen::prelude::wasm_bindgen;
use zobrist_core::editor::{GameEditor, Place};
use zobrist_core::pgn::{self, Entry};
use zobrist_engine::{Conversation, LineCount, Position, ending, numbered_moves};

/// The version that the page shows, the same as that of the desktop app.
#[must_use]
#[wasm_bindgen]
pub fn version() -> String {
    env!("CARGO_PKG_VERSION").to_owned()
}

/// One engine from its start until the page ends its worker.
#[wasm_bindgen]
pub struct BrowserEngine {
    conversation: Conversation,
    commands: Vec<String>,
    revision: usize,
    search: Position,
    root: Chess,
}

/// What the engine panel shows for the position on the board.
#[wasm_bindgen(getter_with_clone)]
pub struct EnginePicture {
    /// Most recent search depth in plies.
    pub depth: Option<u32>,
    /// Most recent search speed, in positions per second.
    #[wasm_bindgen(js_name = nodesPerSecond)]
    pub nodes_per_second: Option<u32>,
    /// Number of lines that the engine searches for.
    #[wasm_bindgen(js_name = lineCount)]
    pub line_count: u8,
    /// Largest number of lines that the engine offers.
    #[wasm_bindgen(js_name = maximumLines)]
    pub maximum_lines: u8,
    /// The lines so far, the best one first.
    pub lines: Vec<EngineLine>,
    /// How the game ended, if the position has no legal move. The engine then has no line.
    pub ending: Option<String>,
}

/// One line that the engine expects.
#[wasm_bindgen(getter_with_clone)]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EngineLine {
    /// The evaluation from White's point of view.
    pub evaluation: String,
    /// The moves in numbered notation.
    pub notation: String,
}

#[wasm_bindgen]
impl BrowserEngine {
    /// Begins to analyse the position at this place in a PGN game.
    #[wasm_bindgen(constructor)]
    pub fn new(pgn: &str, place: Vec<usize>, line_count: u8) -> Result<Self, String> {
        let (search, root) = position_at(pgn, place)?;
        let (conversation, commands) = Conversation::start(
            "Engine",
            0,
            search.clone(),
            LineCount::try_from(line_count)?,
        );
        Ok(Self {
            conversation,
            commands,
            revision: 0,
            search,
            root,
        })
    }

    /// Follows the board. An edit that leaves the moves up to this place alone changes nothing.
    pub fn follow(&mut self, pgn: &str, place: Vec<usize>, line_count: u8) -> Result<(), String> {
        let line_count = LineCount::try_from(line_count)?;
        let (search, root) = position_at(pgn, place)?;
        if search != self.search {
            self.revision = self.revision.strict_add(1);
            self.search = search;
            self.root = root;
        }
        self.commands.extend(self.conversation.set_search(
            self.revision,
            self.search.clone(),
            line_count,
        )?);
        Ok(())
    }

    /// Reads one line of the engine's output.
    pub fn receive(&mut self, line: &str) -> Result<(), String> {
        self.commands.extend(self.conversation.receive(line)?);
        Ok(())
    }

    /// Hands out the commands that the engine has not been sent yet.
    #[wasm_bindgen(js_name = takeCommands)]
    pub fn take_commands(&mut self) -> Vec<String> {
        std::mem::take(&mut self.commands)
    }

    /// Whether the engine has introduced itself. Until then it can still fail to load.
    #[must_use]
    pub fn identified(&self) -> bool {
        self.conversation.identified()
    }

    /// The analysis of the position that the engine follows.
    pub fn picture(&self) -> Result<EnginePicture, String> {
        let snapshot = self.conversation.snapshot()?;
        let lines = snapshot.lines.into_iter().filter_map(|line| {
            Some(EngineLine {
                evaluation: line.score.for_white(self.root.turn()),
                notation: numbered_moves(&line.moves, &self.root)?,
            })
        });
        Ok(EnginePicture {
            depth: snapshot.depth,
            nodes_per_second: snapshot
                .nodes_per_second
                .and_then(|speed| u32::try_from(speed).ok()),
            line_count: snapshot.line_count.into(),
            maximum_lines: snapshot.maximum_lines.into(),
            lines: lines.collect(),
            ending: ending(&self.root).map(str::to_owned),
        })
    }
}

fn position_at(pgn: &str, place: Vec<usize>) -> Result<(Position, Chess), String> {
    let mut single = None;
    pgn::read_complete_games(pgn.as_bytes(), |entry| {
        if let Entry::Game {
            game,
            problem: None,
            ..
        } = entry
        {
            single = Some(*game);
        }
    })
    .map_err(|error| error.to_string())?;
    let mut editor = GameEditor::new(single.ok_or("The engine cannot read this game.")?);
    editor
        .go_to(Place(place))
        .map_err(|_| "The engine cannot find this move.")?;
    let search = Position::after(
        editor.game().start_position(),
        &editor.moves_to_place(),
        editor.position(),
    );
    Ok((search, editor.position().clone()))
}
