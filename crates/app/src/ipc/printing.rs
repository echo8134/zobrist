//! The games of a collection as the print window needs them, and the print dialog of the system.

use std::io;
use std::num::NonZeroU64;

use serde::{Deserialize, Serialize};
use shakmaty::{Chess, EnPassantMode, fen::Fen};
#[cfg(desktop)]
use tauri::Manager as _;
use tauri::Window;
use ts_rs::TS;
use zobrist_core::comment::MoveReadings;
use zobrist_core::editor::{GameEditor, Place, PlacedStep};
use zobrist_core::game::{Game, MainLine};

use super::{CurrentPlace, GameResult, NotationMove, Response, Tag, comment_texts};

/// The annotation glyph and the text in a comment that both ask for a diagram.
const DIAGRAM_SYMBOL: &str = "$220";
const DIAGRAM_COMMENT: &str = "[#]";

/// A stored game with its whole notation. It is no open game and cannot be edited.
#[derive(Debug, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseGame {
    #[ts(type = "number")]
    number: NonZeroU64,
    tags: Vec<Tag>,
    result: GameResult,
    /// Whether the game starts from a position of its own.
    set_up: bool,
    /// The position before the first move.
    fen: String,
    /// The comments of a game without moves.
    start_comments: Vec<String>,
    notation: Vec<NotationMove>,
    /// The positions that the annotator marked, in the order of the notation.
    diagrams: Vec<Diagram>,
}

/// A marked position beside a move. The notation no longer contains the mark.
#[derive(Debug, PartialEq, Eq, Serialize, TS)]
pub struct Diagram {
    /// The move, or nothing in a game without moves.
    place: Vec<usize>,
    /// Whether the mark stands before the move and shows the position there.
    before: bool,
    fen: String,
}

impl DatabaseGame {
    pub(super) fn read(number: NonZeroU64, game: Game) -> Self {
        let start = game.start_position().clone();
        let mut start_comments = match game.main_line() {
            MainLine::Empty { comments } => comment_texts(comments, &mut MoveReadings::default()),
            MainLine::Moves(_) => Vec::new(),
        };
        let editor = GameEditor::new(game);
        let mut notation = NotationMove::line(
            editor.walk(),
            false,
            &Place::default(),
            &mut CurrentPlace::default(),
        );
        let mut diagrams = Vec::new();
        if take_comment_marks(&mut start_comments) {
            diagrams.push(Diagram::new(&[], false, &start));
        }
        take_diagrams(editor.walk(), &mut notation, &mut diagrams);
        let game = editor.game();
        Self {
            number,
            tags: game
                .tags()
                .iter()
                .map(|tag| Tag {
                    name: tag.name.clone(),
                    value: tag.value.clone(),
                })
                .collect(),
            result: game.result().into(),
            set_up: start != Chess::default(),
            fen: fen(&start),
            start_comments,
            notation,
            diagrams,
        }
    }
}

impl Diagram {
    fn new(place: &[usize], before: bool, position: &Chess) -> Self {
        Self {
            place: place.to_vec(),
            before,
            fen: fen(position),
        }
    }
}

fn fen(position: &Chess) -> String {
    Fen::from_position(position, EnPassantMode::Legal).to_string()
}

/// Moves the marks of a line and its variations from the notation to the list of diagrams.
fn take_diagrams<'game>(
    steps: impl Iterator<Item = PlacedStep<'game>>,
    moves: &mut [NotationMove],
    diagrams: &mut Vec<Diagram>,
) {
    for (placed, notation) in steps.zip(moves) {
        let step = placed.step();
        if take_comment_marks(&mut notation.comments_before) {
            diagrams.push(Diagram::new(&notation.place, true, step.position_before()));
        }
        let symbols = notation.symbols.len();
        notation.symbols.retain(|symbol| symbol != DIAGRAM_SYMBOL);
        let in_comment = take_comment_marks(&mut notation.comments_after);
        if in_comment || notation.symbols.len() < symbols {
            diagrams.push(Diagram::new(&notation.place, false, &step.position_after()));
        }
        for (line, variation) in placed.variations().zip(&mut notation.variations) {
            take_diagrams(line, variation, diagrams);
        }
    }
}

/// Removes the marks and the comments that held nothing else. Returns whether there was a mark.
fn take_comment_marks(comments: &mut Vec<String>) -> bool {
    let mut marked = false;
    comments.retain_mut(|comment| {
        if !comment.contains(DIAGRAM_COMMENT) {
            return true;
        }
        marked = true;
        *comment = comment
            .split(DIAGRAM_COMMENT)
            .map(str::trim)
            .filter(|text| !text.is_empty())
            .collect::<Vec<_>>()
            .join(" ");
        !comment.is_empty()
    });
    marked
}

/// The paper sizes that the print window offers.
#[derive(Clone, Copy, Debug, Deserialize, TS)]
pub enum Paper {
    /// 210 × 297 mm.
    A4,
    /// 148 × 210 mm.
    A5,
    /// 8.5 × 11 inches.
    Letter,
}

/// Opens the print dialog for the page that the window shows. The answer does not wait for the
/// player, because the dialogs of the three systems report their end in different ways.
#[cfg(desktop)]
pub(super) fn print(window: &Window, paper: Paper) -> io::Result<Response> {
    let view = window
        .get_webview_window(window.label())
        .ok_or_else(|| io::Error::other("The window is closed."))?;
    // The other systems read the paper size from the stylesheet of the page.
    #[cfg(all(desktop, not(target_os = "linux")))]
    let opened = {
        let _: Paper = paper;
        view.print()
    };
    #[cfg(target_os = "linux")]
    let opened = view.with_webview(move |view| {
        use gtk::prelude::{Cast as _, WidgetExt as _};
        use webkit2gtk::PrintOperationExt as _;

        let setup = gtk::PageSetup::new();
        setup.set_paper_size(&gtk::PaperSize::new(Some(match paper {
            Paper::A4 => gtk::PAPER_NAME_A4.as_str(),
            Paper::A5 => gtk::PAPER_NAME_A5.as_str(),
            Paper::Letter => gtk::PAPER_NAME_LETTER.as_str(),
        })));
        // The pages have margins of their own.
        setup.set_top_margin(0.0, gtk::Unit::Mm);
        setup.set_bottom_margin(0.0, gtk::Unit::Mm);
        setup.set_left_margin(0.0, gtk::Unit::Mm);
        setup.set_right_margin(0.0, gtk::Unit::Mm);
        let view = view.inner();
        let operation = webkit2gtk::PrintOperation::new(&view);
        operation.set_page_setup(&setup);
        let window = view
            .toplevel()
            .and_then(|window| window.downcast::<gtk::Window>().ok());
        operation.run_dialog(window.as_ref());
    });
    opened.map_err(io::Error::other)?;
    Ok(Response::PrintPages)
}

/// A phone does not print yet.
#[cfg(mobile)]
pub(super) fn print(_window: &Window, _paper: Paper) -> io::Result<Response> {
    Err(io::ErrorKind::Unsupported.into())
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};
    use zobrist_core::pgn::{self, Entry};

    use super::*;

    fn read(text: &str) -> Value {
        let mut games = Vec::new();
        pgn::read_games(text.as_bytes(), |entry| {
            if let Entry::Game { game, .. } = entry {
                games.push(*game);
            }
        })
        .unwrap();
        json!(DatabaseGame::read(
            NonZeroU64::new(7).unwrap(),
            games.remove(0)
        ))
    }

    #[test]
    fn a_marked_position_becomes_a_diagram_and_the_mark_leaves_the_text() {
        let game = read(
            "[White \"Ada\"]\n\n{[#] Before all.} 1. e4 $1 $220 {Sharp. [#] Look.} \
             (1. d4 {[#]} d5) 1... e5 {Quiet.} 1-0",
        );
        assert_eq!(game["number"], 7);
        assert_eq!(game["tags"], json!([{"name":"White","value":"Ada"}]));
        assert_eq!(game["result"], "whiteWin");
        assert_eq!(game["setUp"], false);
        assert_eq!(
            game["diagrams"],
            json!([
                {
                    "place": [0], "before": true,
                    "fen": "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
                },
                {
                    "place": [0], "before": false,
                    "fen": "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1"
                },
                {
                    "place": [1], "before": false,
                    "fen": "rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq - 0 1"
                }
            ])
        );
        let first = &game["notation"][0];
        assert_eq!(first["commentsBefore"], json!(["Before all."]));
        assert_eq!(first["symbols"], json!(["!"]));
        assert_eq!(first["commentsAfter"], json!(["Sharp. Look."]));
        assert_eq!(first["variations"][0][0]["commentsAfter"], json!([]));
        assert_eq!(game["notation"][1]["commentsAfter"], json!(["Quiet."]));
    }

    #[test]
    fn a_set_up_position_is_kept_for_a_game_without_moves() {
        let game =
            read("[SetUp \"1\"]\n[FEN \"8/8/8/4k3/8/4K3/4P3/8 w - - 0 1\"]\n\n{Who wins? [#]} *");
        assert_eq!(game["setUp"], true);
        assert_eq!(game["fen"], "8/8/8/4k3/8/4K3/4P3/8 w - - 0 1");
        assert_eq!(game["startComments"], json!(["Who wins?"]));
        assert_eq!(game["notation"], json!([]));
        assert_eq!(
            game["diagrams"],
            json!([
                {"place": [], "before": false, "fen": "8/8/8/4k3/8/4K3/4P3/8 w - - 0 1"}
            ])
        );
    }
}
