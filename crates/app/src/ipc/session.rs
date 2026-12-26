//! The board session kept in the desktop app's local data directory.

use std::collections::{BTreeMap, HashSet, VecDeque};
use std::fs::{self, File};
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};
use std::process;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::async_runtime::spawn_blocking;
use ts_rs::TS;
use zobrist_core::editor::{GameEditor, Place};
use zobrist_core::game::Game;

use super::game_file::{DatabaseSource, OriginalGame};
use super::{GamePicture, GameSource, Games, OpenGame, Response, SharedGames};

/// An operation on the board tabs kept across app restarts.
#[derive(Deserialize, TS)]
#[serde(tag = "type")]
pub enum SessionRequest {
    /// Check for tasks on first close, or stop pending writes on second close.
    PrepareToClose {
        /// Whether the player has closed the window again.
        abandon: bool,
    },
    /// Load the board session at startup.
    RestoreBoards,
    /// Open the oldest game that another program has sent to this app.
    OpenSentGame,
    /// Keep the settled boards for the next start.
    CheckpointBoards {
        /// The open boards in tab order.
        boards: Vec<BoardTab>,
        /// The selected open game, when a board is shown.
        selected: Option<usize>,
    },
    /// Save the boards before closing the window.
    QuitWithBoards {
        /// The open boards in tab order.
        boards: Vec<BoardTab>,
        /// The selected open game, when a board is shown.
        selected: Option<usize>,
    },
}

/// An open board as the window shows it.
#[derive(Deserialize, TS)]
pub struct BoardTab {
    game: usize,
    /// The tiles of the board, as a text that only the view reads.
    #[ts(optional)]
    tiles: Option<String>,
}

/// How many games can wait. Each one opens a board, so more than these are left out.
const WAITING_GAMES: usize = 10;

/// Games that other programs have sent and the view has not opened yet.
#[derive(Default)]
pub(super) struct SentGames(std::sync::Mutex<VecDeque<SentGame>>);

impl SentGames {
    fn waiting(&self) -> std::sync::MutexGuard<'_, VecDeque<SentGame>> {
        self.0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }
}

enum SentGame {
    Lichess {
        link: String,
    },
    /// Chess.com publishes games only as months of a player.
    ChessCom {
        player: String,
        month: String,
        link: String,
    },
}

impl SentGame {
    /// Reads an address such as `zobrist://game?link=https%3A%2F%2Flichess.org%2FabCD1234`.
    /// Any other address becomes a game without a link, which is refused when it is opened, so
    /// the player learns why nothing came.
    fn from_address(address: &str) -> Self {
        let url = url::Url::parse(address)
            .ok()
            .filter(|url| url.scheme() == "zobrist" && url.host_str() == Some("game"));
        let field = |name: &str| {
            url.iter()
                .flat_map(url::Url::query_pairs)
                .find_map(|(field, text)| (field == name).then(|| text.into_owned()))
        };
        let link = field("link").unwrap_or_default();
        match (field("player"), field("month")) {
            (Some(player), Some(month)) => Self::ChessCom {
                player,
                month,
                link,
            },
            _ => Self::Lichess { link },
        }
    }

    fn fetch(self) -> io::Result<Game> {
        match self {
            Self::Lichess { link } => Ok(zobrist_online::fetch_game(&link)?),
            Self::ChessCom {
                player,
                month,
                link,
            } => zobrist_online::chess_com_game(&player, &month, &link),
        }
    }
}

/// A restored game and the picture at its saved place.
#[derive(Debug, PartialEq, Eq, Serialize, TS)]
pub struct BoardPicture {
    game: usize,
    picture: GamePicture,
    /// The saved tiles of the board. Only the first answer after a start names them.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    tiles: Option<String>,
}

#[derive(PartialEq, Eq, Serialize)]
struct BoardSession {
    boards: Vec<SavedBoard>,
    selected: Option<usize>,
}

#[derive(PartialEq, Eq, Deserialize, Serialize)]
struct SavedBoard {
    #[serde(with = "game_pgn")]
    game: Game,
    place: Vec<usize>,
    #[serde(default)]
    origin: GameSource,
    // Older versions reopen a copy as a board without a PGN target and ignore its original.
    #[serde(skip_serializing_if = "Option::is_none")]
    original: Option<Box<OriginalGame>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    database: Option<DatabaseSource>,
    #[serde(skip_serializing_if = "Option::is_none")]
    tiles: Option<String>,
}

impl SavedBoard {
    fn new(open: &OpenGame, tiles: Option<String>) -> Self {
        let (origin, original) = match &open.file {
            GameSource::Copy(original, _) => (GameSource::New, Some(original.clone())),
            GameSource::Listed(_) | GameSource::Deleted | GameSource::New => {
                (open.file.clone(), None)
            }
        };
        Self {
            game: open.editor.game().clone(),
            place: open.editor.place().0.clone(),
            origin,
            original,
            database: open.file.database().cloned(),
            tiles,
        }
    }
}

#[derive(Default)]
pub(super) struct SessionFile {
    published: Option<BoardSession>,
    pending_backup: Option<PathBuf>,
}

impl SharedGames {
    /// Whether the window has successfully loaded its boards and can save them on quit.
    #[must_use]
    pub fn is_restored(&self) -> bool {
        self.restored_selection.get().is_some()
    }

    /// Keeps a game from the link of another program until the view opens it.
    pub fn receive_link(&self, address: &str) {
        let sent = SentGame::from_address(address);
        let mut waiting = self.sent_games.waiting();
        if waiting.len() < WAITING_GAMES {
            waiting.push_back(sent);
        }
    }

    /// Restores or saves a board session. PGN conversion and file I/O run outside the game lock.
    pub async fn answer_session(
        &self,
        request: SessionRequest,
        directory: PathBuf,
    ) -> io::Result<Response> {
        let quitting = matches!(request, SessionRequest::QuitWithBoards { .. });
        match request {
            SessionRequest::PrepareToClose { abandon } => Ok(self.prepare_to_close(abandon)),
            SessionRequest::OpenSentGame => {
                let Some(sent) = self.sent_games.waiting().pop_front() else {
                    return Ok(Response::OpenSentGame { answer: None });
                };
                let fetched = spawn_blocking(move || sent.fetch())
                    .await
                    .map_err(io::Error::other)?;
                Ok(Response::OpenSentGame {
                    answer: Some(self.games.lock().await.open_fetched(fetched)),
                })
            }
            SessionRequest::RestoreBoards => {
                let mut file = self.one_save.lock().await;
                if let Some(&selected) = self.restored_selection.get() {
                    return Ok(self.games.lock().await.board_pictures(
                        selected,
                        None,
                        BTreeMap::new(),
                    ));
                }
                let restored = spawn_blocking(move || ReopenedBoards::read(&directory))
                    .await
                    .map_err(io::Error::other)?;
                *file = restored.file;
                let mut games = self.games.lock().await;
                let mut selected_game = None;
                let mut tiles = BTreeMap::new();
                // A game opened or closed while the session was loading belongs to this run.
                if games.next_number == 1 {
                    for ReopenedBoard {
                        index,
                        open,
                        tiles: saved,
                    } in restored.boards
                    {
                        let game = games.insert(open);
                        tiles.extend(saved.map(|saved| (game, saved)));
                        if restored.selected == Some(index) {
                            selected_game = Some(game);
                        }
                    }
                }
                self.restored_selection.get_or_init(|| selected_game);
                Ok(games.board_pictures(selected_game, restored.warning, tiles))
            }
            SessionRequest::CheckpointBoards { boards, selected }
            | SessionRequest::QuitWithBoards { boards, selected } => {
                // A board snapshot needs the origin installed by any preceding Save.
                let mut file = self.one_save.lock().await;
                let snapshot = self.games.lock().await.snapshot(boards, selected)?;
                let response = if quitting {
                    Response::QuitWithBoards
                } else {
                    Response::CheckpointBoards
                };
                let unchanged = file.published.as_ref().map_or_else(
                    || !quitting && snapshot.boards.is_empty(),
                    |saved| *saved == snapshot,
                );
                if unchanged && file.pending_backup.is_none() {
                    return Ok(response);
                }
                if let Some(path) = file.pending_backup.clone() {
                    let result = spawn_blocking(move || preserve_original(&path))
                        .await
                        .map_err(io::Error::other)?;
                    match result {
                        Ok(_) => (),
                        Err(error) if error.kind() == ErrorKind::NotFound => (),
                        Err(error) => return Err(error),
                    }
                    file.pending_backup = None;
                }
                file.published = Some(
                    spawn_blocking(move || snapshot.write(&directory))
                        .await
                        .map_err(io::Error::other)??,
                );
                Ok(response)
            }
        }
    }
}

impl Games {
    fn board_pictures(
        &self,
        selected: Option<usize>,
        warning: Option<String>,
        mut tiles: BTreeMap<usize, String>,
    ) -> Response {
        Response::RestoreBoards {
            boards: self
                .open_games
                .iter()
                .map(|(&game, open)| BoardPicture {
                    game,
                    picture: open.picture(),
                    tiles: tiles.remove(&game),
                })
                .collect(),
            selected: selected.filter(|game| self.open_games.contains_key(game)),
            warning,
        }
    }

    fn snapshot(&self, boards: Vec<BoardTab>, selected: Option<usize>) -> io::Result<BoardSession> {
        let selected = selected
            .map(|game| {
                boards
                    .iter()
                    .position(|board| board.game == game)
                    .ok_or_else(|| {
                        io::Error::new(ErrorKind::InvalidInput, "The selected board is not open.")
                    })
            })
            .transpose()?;
        if boards.len() != self.open_games.len() {
            return Err(io::Error::new(
                ErrorKind::InvalidInput,
                "The tab list does not match the open boards.",
            ));
        }
        let mut seen = HashSet::new();
        let boards = boards
            .into_iter()
            .map(|BoardTab { game, tiles }| {
                let open = self
                    .open_games
                    .get(&game)
                    .filter(|_| seen.insert(game))
                    .ok_or_else(|| {
                        io::Error::new(
                            ErrorKind::InvalidInput,
                            "The tab list must name each open board once.",
                        )
                    })?;
                Ok(SavedBoard::new(open, tiles))
            })
            .collect::<io::Result<_>>()?;
        Ok(BoardSession { boards, selected })
    }
}

#[derive(Deserialize)]
struct SessionRecord {
    boards: Vec<Value>,
    #[serde(default)]
    selected: Value,
}

struct ReopenedBoard {
    /// The place of the board in the saved session.
    index: usize,
    open: OpenGame,
    tiles: Option<String>,
}

#[derive(Default)]
struct ReopenedBoards {
    boards: Vec<ReopenedBoard>,
    selected: Option<usize>,
    warning: Option<String>,
    file: SessionFile,
}

impl ReopenedBoards {
    fn read(directory: &Path) -> Self {
        let path = directory.join("boards.json");
        let mut restored = Self::default();
        let record = match fs::symlink_metadata(&path) {
            Err(error) if error.kind() == ErrorKind::NotFound => return restored,
            Ok(entry) if entry.is_file() || (entry.is_symlink() && path.is_file()) => {
                File::open(&path)
                    .ok()
                    .and_then(|file| serde_json::from_reader(io::BufReader::new(file)).ok())
            }
            _ => None,
        };
        let problem = match record {
            Some(record) => restored.reopen(record),
            None => Some("Could not read the board session.".to_owned()),
        };
        let snapshot = BoardSession {
            boards: restored
                .boards
                .iter()
                .map(|board| SavedBoard::new(&board.open, board.tiles.clone()))
                .collect(),
            selected: restored
                .boards
                .iter()
                .position(|board| Some(board.index) == restored.selected),
        };
        if let Some(problem) = problem {
            let mut location = if let Ok(backup) = preserve_original(&path) {
                format!("The original file was kept at {}.", backup.display())
            } else {
                let location = format!(
                    "The original file could not be moved and is still at {}.",
                    path.display()
                );
                restored.file.pending_backup = Some(path);
                location
            };
            if restored.file.pending_backup.is_none() && !snapshot.boards.is_empty() {
                match snapshot.write(directory) {
                    Ok(saved) => restored.file.published = Some(saved),
                    Err(_) => {
                        location.push_str(" The reopened boards could not be saved for restart.");
                    }
                }
            }
            restored.warning = Some(format!(
                "{problem} {location} Your PGN files are untouched. You can open a board and keep playing."
            ));
        } else {
            restored.file.published = Some(snapshot);
        }
        restored
    }

    fn reopen(&mut self, record: SessionRecord) -> Option<String> {
        let count = record.boards.len();
        self.selected = record
            .selected
            .as_u64()
            .and_then(|number| usize::try_from(number).ok())
            .filter(|&index| index < count);
        self.boards = record
            .boards
            .into_iter()
            .enumerate()
            .filter_map(|(index, value)| {
                let board: SavedBoard = serde_json::from_value(value).ok()?;
                let source = match (board.origin, board.original) {
                    (GameSource::New, Some(original)) => GameSource::Copy(
                        original,
                        board.database.filter(|source| {
                            source.path.is_absolute() && source.resolved.is_absolute()
                        }),
                    ),
                    (_, Some(_)) => return None,
                    (GameSource::Listed(file), None) if !file.path.is_absolute() => return None,
                    (origin, None) => origin,
                };
                let mut editor = GameEditor::new(board.game);
                editor.go_to(Place(board.place)).ok()?;
                Some(ReopenedBoard {
                    index,
                    open: OpenGame::new(editor, source),
                    tiles: board.tiles,
                })
            })
            .collect();
        match count - self.boards.len() {
            0 if !record.selected.is_null() && self.selected.is_none() => {
                Some("Could not restore the selected board.".to_owned())
            }
            0 => None,
            1 => Some("1 board could not be reopened.".to_owned()),
            lost => Some(format!("{lost} boards could not be reopened.")),
        }
    }
}

fn preserve_original(path: &Path) -> io::Result<PathBuf> {
    let kind = fs::symlink_metadata(path)?.file_type();
    if !kind.is_file() && !kind.is_symlink() {
        return Err(io::Error::other("The board session is not a regular file."));
    }
    let mut number = 1_u64;
    loop {
        let backup = path.with_file_name(format!("boards-recovery-{number}.json"));
        // Reserve the destination before rename, which would otherwise replace an earlier backup.
        match File::create_new(&backup) {
            Ok(reservation) => drop(reservation),
            Err(error) if error.kind() == ErrorKind::AlreadyExists => {
                number += 1;
                continue;
            }
            Err(error) => return Err(error),
        }
        if let Err(error) = fs::rename(path, &backup) {
            let _cleanup = fs::remove_file(backup);
            return Err(error);
        }
        return Ok(backup);
    }
}

impl BoardSession {
    fn write(self, directory: &Path) -> io::Result<Self> {
        let staged = self.stage(directory)?;
        if let Err(error) = fs::rename(&staged, directory.join("boards.json")) {
            let _cleanup = fs::remove_file(staged);
            return Err(error);
        }
        Ok(self)
    }

    fn stage(&self, directory: &Path) -> io::Result<PathBuf> {
        fs::create_dir_all(directory)?;
        let contents = serde_json::to_vec(self)?;
        // Another process may be quitting, or a crash may have left its stage behind.
        let mut attempt = 0_u64;
        let (staged, mut file) = loop {
            let path = directory.join(format!("boards-{}-{attempt}.tmp", process::id()));
            match File::create_new(&path) {
                Ok(file) => break (path, file),
                Err(error) if error.kind() == ErrorKind::AlreadyExists => attempt += 1,
                Err(error) => return Err(error),
            }
        };
        let written = io::Write::write_all(&mut file, &contents).and_then(|()| file.sync_all());
        drop(file);
        if let Err(error) = written {
            let _cleanup = fs::remove_file(staged);
            return Err(error);
        }
        Ok(staged)
    }
}

/// PGN keeps the game model independent of the session's JSON format.
pub(super) mod game_pgn {
    use std::io;

    use serde::{Deserialize, Deserializer, Serializer, de, ser};
    use zobrist_core::game::Game;
    use zobrist_core::pgn::{self, Entry};

    use crate::ipc::pgn_text;

    fn read(text: &str) -> io::Result<Game> {
        let mut entries = Vec::new();
        pgn::read_games(text.as_bytes(), |entry| entries.push(entry))?;
        if entries.len() == 1
            && let Some(Entry::Game { game, problem, .. }) = entries.pop()
            // The writer can preserve an invalid FEN in an empty game. Other damaged
            // move text would lose everything after its first problem on reopening.
            && (problem.is_none() || pgn_text(&game)? == text)
        {
            return Ok(*game);
        }
        Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "The board session contains an incomplete game.",
        ))
    }

    pub(in crate::ipc) fn serialize<S: Serializer>(
        game: &Game,
        serializer: S,
    ) -> Result<S::Ok, S::Error> {
        let pgn = pgn_text(game).map_err(ser::Error::custom)?;
        if read(&pgn).map_err(ser::Error::custom)? != *game {
            return Err(ser::Error::custom(
                "The game cannot be reopened from its PGN.",
            ));
        }
        serializer.serialize_str(&pgn)
    }

    pub(in crate::ipc) fn deserialize<'de, D: Deserializer<'de>>(
        deserializer: D,
    ) -> Result<Game, D::Error> {
        read(&String::deserialize(deserializer)?).map_err(de::Error::custom)
    }
}

#[cfg(test)]
mod tests;
