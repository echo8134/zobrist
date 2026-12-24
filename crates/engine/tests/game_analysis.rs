//! Whole games analysed through the public UCI protocol.

use std::{
    env, fs, io,
    path::{Path, PathBuf},
    process,
    sync::{Mutex, PoisonError},
    time::Duration,
};

use zobrist_core::pgn::{Entry, read_games, write_game};
use zobrist_engine::{AnalysedGame, GameAnalyser};

// On Unix, another test forking as we write its sibling's script can inherit the
// writable descriptor until exec and make the script temporarily unexecutable.
static SCRIPT_START: Mutex<()> = Mutex::new(());

struct Fixture {
    directory: PathBuf,
    analyser: GameAnalyser,
}

impl Fixture {
    /// An engine that answers `go` with the score at the index of the moves played so far.
    fn start(label: &str, option: &str, scores: &[&str]) -> io::Result<Self> {
        let _starting = SCRIPT_START.lock().unwrap_or_else(PoisonError::into_inner);
        let directory = env::temp_dir().join(format!("zobrist-games-{label}-{}", process::id()));
        fs::create_dir_all(&directory)?;
        fs::write(directory.join("scores"), scores.join("\n") + "\n")?;
        let program = write_engine(&directory, option)?;
        let analyser = GameAnalyser::start(&program, Duration::from_millis(50))?;
        Ok(Self {
            directory,
            analyser,
        })
    }

    fn analyse(&mut self, pgn: &str) -> io::Result<AnalysedGame> {
        let mut games = Vec::new();
        read_games(pgn.as_bytes(), |entry| {
            if let Entry::Game { game, .. } = entry {
                games.push(*game);
            }
        })?;
        self.analyser.analyse(games.remove(0))
    }

    fn commands(&self) -> io::Result<Vec<String>> {
        let text = fs::read_to_string(self.directory.join("commands"))?;
        Ok(text.lines().map(str::to_owned).collect())
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.directory).ok();
    }
}

#[cfg(unix)]
fn write_engine(directory: &Path, option: &str) -> io::Result<PathBuf> {
    use std::os::unix::fs::PermissionsExt as _;
    let program = directory.join("engine");
    fs::write(
        &program,
        format!(
            r#"#!/bin/sh
folder=${{0%/*}}
while read -r command; do
    echo "$command" >> "$folder/commands"
    case "$command" in
      uci) echo '{option}'; echo uciok ;;
      isready) echo readyok ;;
      position*moves*) set -- ${{command#*moves}}; index=$(($# + 1)) ;;
      position*) index=1 ;;
      go*) score=$(sed -n "${{index}}p" "$folder/scores")
           if [ -n "$score" ]; then echo "info depth 9 score $score pv a1a1"; fi
           echo 'info depth 10 score cp 900 lowerbound pv a1a1'
           echo 'bestmove a1a1' ;;
      quit) exit ;;
    esac
done
"#
        ),
    )?;
    fs::set_permissions(&program, fs::Permissions::from_mode(0o700))?;
    Ok(program)
}

#[cfg(windows)]
fn write_engine(directory: &Path, option: &str) -> io::Result<PathBuf> {
    let program = directory.join("engine.cmd");
    fs::write(
        &program,
        format!(
            r#"@powershell.exe -NoProfile -NonInteractive -Command "$scores = @(Get-Content '%~dp0scores'); while ($line = [Console]::ReadLine()) {{ [IO.File]::AppendAllText('%~dp0commands', $line + [Environment]::NewLine); switch -wildcard ($line) {{ 'uci' {{ '{option}'; 'uciok' }} 'isready' {{ 'readyok' }} 'position*' {{ $index = 0 }} 'position*moves*' {{ $index = ($line -replace '.*moves ', '').Split(' ').Count }} 'go*' {{ if ($scores[$index]) {{ 'info depth 9 score ' + $scores[$index] + ' pv a1a1' }}; 'info depth 10 score cp 900 lowerbound pv a1a1'; 'bestmove a1a1' }} 'quit' {{ exit }} }} }}"
"#
        ),
    )?;
    Ok(program)
}

fn pgn(analysed: &AnalysedGame) -> io::Result<String> {
    let mut text = Vec::new();
    write_game(&analysed.game, &mut text)?;
    String::from_utf8(text).map_err(io::Error::other)
}

#[test]
fn evaluates_each_move_for_white_and_averages_the_loss_of_each_side() -> io::Result<()> {
    // Engines score a position for the side to move.
    let scores = [
        "cp 30", "cp -30", "cp 30", "cp -10", "cp 10", "cp 40", "mate 1",
    ];
    let mut fixture = Fixture::start("mate", "id name Engine", &scores)?;
    let analysed = fixture.analyse(
        "[White \"Ada\"]\n\n1. e4 {[%eval 5.00,3] Centre. [%clk 0:01:00]} e5 (1... c5 {Sharp.}) \
         2. Bc4 Nc6 3. Qh5 Nf6?? 4. Qxf7# 1-0\n",
    )?;
    assert_eq!(
        pgn(&analysed)?,
        "[White \"Ada\"]\n\n\
         1. e4 {[%eval 0.30] Centre. [%clk 0:01:00]} 1... e5 {[%eval 0.30]} (1... c5 {Sharp.}) \
         2. Bc4 {[%eval 0.10]} 2... Nc6 {[%eval 0.10]} 3. Qh5 {[%eval -0.40]} \
         3... Nf6 $4 {[%eval #1]} 4. Qxf7# 1-0\n"
    );
    // White lost 0, 20, 50 and 0. Black lost 0, 0 and 1040, because a mate counts ten pawns.
    assert_eq!(analysed.white_loss, Some(18));
    assert_eq!(analysed.black_loss, Some(347));
    let commands = fixture.commands()?;
    assert_eq!(
        commands[..8],
        [
            "uci",
            "isready",
            "ucinewgame",
            "isready",
            "position startpos",
            "go movetime 50",
            "isready",
            "position startpos moves e2e4",
        ]
    );
    // The mate on the board needs no search.
    assert_eq!(commands.last().map(String::as_str), Some("go movetime 50"));
    assert_eq!(
        commands[commands.len() - 2],
        "position startpos moves e2e4 e7e5 f1c4 b8c6 d1h5 g8f6"
    );
    Ok(())
}

#[test]
fn a_blunder_costs_twenty_pawns_at_most_and_a_side_without_a_move_has_no_loss() -> io::Result<()> {
    let mut fixture = Fixture::start("limit", "id name Engine", &["cp 9000", "cp 9000"])?;
    let analysed = fixture.analyse("1. g4 *")?;
    assert_eq!(pgn(&analysed)?, "1. g4 {[%eval -90.00]} *\n");
    assert_eq!(
        (analysed.white_loss, analysed.black_loss),
        (Some(2000), None)
    );
    let empty = fixture.analyse("[White \"Ada\"]\n\n*")?;
    assert_eq!((empty.white_loss, empty.black_loss), (None, None));
    Ok(())
}

#[test]
fn a_stalemate_is_level_without_asking_the_engine() -> io::Result<()> {
    let mut fixture = Fixture::start("stalemate", "id name Engine", &["cp 700"])?;
    let analysed = fixture
        .analyse("[SetUp \"1\"]\n[FEN \"7k/8/6K1/8/8/8/8/5Q2 w - - 0 1\"]\n\n1. Qf7 1/2-1/2")?;
    assert!(pgn(&analysed)?.ends_with("1. Qf7 {[%eval 0.00]} 1/2-1/2\n"));
    assert_eq!(analysed.white_loss, Some(700));
    Ok(())
}

#[test]
fn a_chess960_game_needs_an_engine_that_plays_it() -> io::Result<()> {
    let chess960 = "[Variant \"Chess960\"]\n[SetUp \"1\"]\n\
        [FEN \"bqnrkrnb/pppppppp/8/8/8/8/PPPPPPPP/BQNRKRNB w FDfd - 0 1\"]\n\n1. e4 *";
    let mut plain = Fixture::start("standard", "id name Engine", &["cp 10", "cp -10"])?;
    assert_eq!(
        plain.analyse(chess960).unwrap_err().to_string(),
        "This engine does not support Chess960 castling."
    );
    let option = "option name UCI_Chess960 type check default false";
    let mut able = Fixture::start("chess960", option, &["cp 10", "cp -10"])?;
    able.analyse(chess960)?;
    able.analyse("1. e4 *")?;
    let switches: Vec<_> = able
        .commands()?
        .into_iter()
        .filter(|command| command.starts_with("setoption"))
        .collect();
    assert_eq!(
        switches,
        [
            "setoption name UCI_Chess960 value true",
            "setoption name UCI_Chess960 value false"
        ]
    );
    Ok(())
}

#[test]
fn an_engine_without_a_score_ends_the_analysis_with_the_position() -> io::Result<()> {
    let mut fixture = Fixture::start("silent", "id name Engine", &["cp 10", ""])?;
    assert_eq!(
        fixture.analyse("1. e4 *").unwrap_err().to_string(),
        "The engine gave no evaluation for “position startpos moves e2e4”."
    );
    Ok(())
}
