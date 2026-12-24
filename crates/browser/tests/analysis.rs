//! The exchange between the web client and an engine in the browser.

use zobrist_browser::{BrowserEngine, EngineLine};

const GAME: &str = "1. e4 e5 2. Nf3 (2. f4) Nc6 *";

fn searching(pgn: &str, place: Vec<usize>, line_count: u8) -> Result<BrowserEngine, String> {
    let mut engine = BrowserEngine::new(pgn, place, line_count)?;
    for line in [
        "id name Stockfish 19 Lite",
        "option name MultiPV type spin default 1 min 1 max 256",
        "uciok",
        "readyok",
    ] {
        engine.receive(line)?;
    }
    Ok(engine)
}

fn line(evaluation: &str, notation: &str) -> EngineLine {
    EngineLine {
        evaluation: evaluation.into(),
        notation: notation.into(),
    }
}

#[test]
fn starts_a_search_with_the_moves_before_the_position() {
    let mut engine = searching(GAME, vec![0, 0, 1], 2).unwrap();
    assert_eq!(
        engine.take_commands(),
        [
            "uci",
            "setoption name MultiPV value 2",
            "isready",
            "position startpos moves e2e4 e7e5 f2f4",
            "go infinite",
        ]
    );
    assert_eq!(engine.take_commands(), Vec::<String>::new());
}

#[test]
fn an_engine_has_loaded_once_it_introduced_itself() {
    let mut engine = BrowserEngine::new(GAME, vec![], 1).unwrap();
    engine.receive("id name Stockfish 19 Lite").unwrap();
    assert!(!engine.identified());
    engine.receive("uciok").unwrap();
    assert!(engine.identified());
}

#[test]
fn shows_lines_with_numbered_moves_and_evaluations_for_white() {
    let mut engine = searching(GAME, vec![0], 2).unwrap();
    engine
        .receive("info depth 14 multipv 1 score cp -31 nps 459910 pv e7e5 g1f3 b8c6")
        .unwrap();
    engine
        .receive("info depth 14 multipv 2 score mate 3 nps 460000 pv c7c5 g1f3")
        .unwrap();
    let picture = engine.picture().unwrap();
    assert_eq!(picture.depth, Some(14));
    assert_eq!(picture.nodes_per_second, Some(460_000));
    assert_eq!((picture.line_count, picture.maximum_lines), (2, 5));
    assert_eq!(
        picture.lines,
        [
            line("+0.31", "1... e5 2. Nf3 Nc6"),
            line("Black mates in 3", "1... c5 2. Nf3"),
        ]
    );
}

#[test]
fn a_position_without_legal_moves_names_its_ending() {
    let mate = "1. e4 f6 2. d4 g5 3. Qh5# 1-0";
    let mut engine = searching(mate, vec![0; 5], 1).unwrap();
    engine.receive("info depth 0 score mate 0").unwrap();
    engine.receive("bestmove (none)").unwrap();
    let picture = engine.picture().unwrap();
    assert_eq!(picture.ending.as_deref(), Some("Checkmate"));
    assert_eq!(picture.lines, []);

    engine.follow(mate, vec![0; 4], 1).unwrap();
    assert_eq!(engine.picture().unwrap().ending, None);

    let stalemate = "[SetUp \"1\"]\n[FEN \"7k/8/8/8/8/8/8/4KQ2 w - - 0 1\"]\n\n1. Qf7 1/2-1/2";
    engine.follow(stalemate, vec![0], 1).unwrap();
    assert_eq!(
        engine.picture().unwrap().ending.as_deref(),
        Some("Stalemate")
    );
}

#[test]
fn a_move_clears_the_lines_and_drops_what_the_old_search_still_says() {
    let mut engine = searching(GAME, vec![], 1).unwrap();
    engine
        .receive("info depth 9 score cp 30 pv e2e4 e7e5")
        .unwrap();
    engine.take_commands();

    engine.follow(GAME, vec![0], 1).unwrap();
    assert_eq!(engine.take_commands(), ["stop"]);
    engine
        .receive("info depth 10 score cp 30 pv e2e4 e7e5")
        .unwrap();
    assert_eq!(engine.picture().unwrap().lines, []);

    engine.receive("bestmove e2e4").unwrap();
    assert_eq!(
        engine.take_commands(),
        ["position startpos moves e2e4", "go infinite"]
    );
    engine.receive("info depth 1 score cp -20 pv e7e5").unwrap();
    assert_eq!(engine.picture().unwrap().lines, [line("+0.20", "1... e5")]);
}

#[test]
fn a_comment_leaves_the_search_running() {
    let mut engine = searching(GAME, vec![0], 1).unwrap();
    engine.receive("info depth 9 score cp 0 pv e7e5").unwrap();
    engine.take_commands();
    engine
        .follow("1. e4 {best by test} e5 2. Nf3 *", vec![0], 1)
        .unwrap();
    assert_eq!(engine.take_commands(), Vec::<String>::new());
    assert_eq!(engine.picture().unwrap().lines, [line("+0.00", "1... e5")]);
}

#[test]
fn refuses_a_game_a_place_or_a_line_count_that_it_cannot_follow() {
    let refusal = |pgn, place, line_count| BrowserEngine::new(pgn, place, line_count).err();
    assert_eq!(
        refusal("1. e5 *", vec![], 1).as_deref(),
        Some("The engine cannot read this game.")
    );
    assert_eq!(
        refusal(GAME, vec![0, 7], 1).as_deref(),
        Some("The engine cannot find this move.")
    );
    assert_eq!(
        refusal(GAME, vec![], 6).as_deref(),
        Some("Choose between one and five engine lines.")
    );
}
