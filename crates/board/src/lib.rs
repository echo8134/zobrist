//! What the desktop app and the web client draw of an open game, and the edits they send.
//!
//! The desktop app keeps its open games in its own process and the web client keeps them in the
//! browser. Both draw the same picture and send the same edits, so the types stand here. Nothing
//! in this crate reads or writes a file.

mod drawing;
mod edit;
mod picture;
mod position;
mod puzzle;
mod puzzle_package;
mod training;

pub use drawing::{BoardShapes, ShapeEdit, ShapeEditFields};
pub use edit::{EditableTag, MoveAction, MoveEdit, Promotion};
pub use picture::{
    CurrentPlace, EditorPicture, GameResult, LegalMove, MoveEvaluation, MoveSquares, MoveSymbol,
    NotationMove, OpeningName, PositionSymbol, RecordedClock, Side, Tag, comment_texts, first_game,
    pgn_text,
};
pub use position::{PositionDraft, PositionFields, PositionInput, square, start_position};
pub use puzzle::{
    ExerciseMove, ExercisePosition, PackagePuzzle, PackageQuestion, PuzzleAnswer, PuzzleDownload,
    PuzzlePackage, PuzzlePackageRequest, PuzzleResult, PuzzleStart,
};
pub use puzzle_package::{PackagePuzzles, PackageReader};
pub use training::{LichessPuzzle, PuzzleTry, TrainingEntry};
