//! The index file beside a collection, as the callers that write and search it see it.

use std::collections::HashMap;
use std::error::Error;
use std::fs::File;
use std::io::{Seek, SeekFrom, Write};
use std::num::{NonZeroU64, NonZeroUsize};
use std::ops::RangeInclusive;
use std::path::{Path, PathBuf};
use std::{env, fs, io, process, slice, thread};

use shakmaty::fen::Fen;
use shakmaty::uci::UciMove;
use shakmaty::{CastlingMode, Chess, Color, KnownOutcome, Outcome, Position};
use zobrist_core::game::{AnnotationSymbol, Game, GameBuilder, Tag};
use zobrist_store::{
    ComparisonMove, Database, DatabaseMove, DatabaseWriter, GameColumn, GameQuery, PendingWrite,
    PgnGameRow, PositionComparison, append_database_game, pgn_year, position_index_path,
};

type Result<T> = std::result::Result<T, Box<dyn Error>>;

struct Directory(PathBuf);

impl Directory {
    fn new(test: &str) -> Result<Self> {
        let path = env::temp_dir().join(format!("zobrist-index-{test}-{}", process::id()));
        fs::create_dir(&path)?;
        Ok(Self(path))
    }
}

impl Drop for Directory {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).ok();
    }
}

fn store(path: &Path, games: &[Game]) -> Result<()> {
    let mut writer = DatabaseWriter::create(path)?;
    for game in games {
        writer.push(game)?;
    }
    writer.finish()?;
    Ok(())
}

fn write_index(collection: &Path, index: &Path) -> Result<()> {
    let task = PendingWrite::default();
    Database::open(collection)?.write_position_index(index, &task)?;
    task.finish();
    Ok(())
}

fn indexed(collection: &Path, index: &Path) -> Result<Database> {
    let mut database = Database::open(collection)?;
    assert!(database.use_position_index(index)?);
    Ok(database)
}

fn tag(name: &str, value: &str) -> Tag {
    Tag {
        name: name.to_owned(),
        value: value.to_owned(),
    }
}

fn after(moves: &str) -> Result<Chess> {
    Ok(played(Vec::new(), moves)?.position().clone())
}

fn play(tags: &[(&str, &str)], moves: &str, result: Outcome) -> Result<Game> {
    let tags = tags.iter().map(|(name, value)| tag(name, value)).collect();
    Ok(played(tags, moves)?.finish(result))
}

fn played(tags: Vec<Tag>, moves: &str) -> Result<GameBuilder> {
    let mut game = GameBuilder::new(tags, Chess::new());
    for san in moves.split_whitespace() {
        game.play(san.parse()?)
            .map_err(|error| format!("{san}: {error:?}"))?;
    }
    Ok(game)
}

fn position(fen: &str, mode: CastlingMode) -> Result<Chess> {
    Ok(fen.parse::<Fen>()?.into_position(mode)?)
}

fn search(
    database: &Database,
    target: &Chess,
    san: Option<&str>,
    page: usize,
    years: Option<&RangeInclusive<u16>>,
) -> Result<PositionComparison> {
    let page = NonZeroUsize::new(page).ok_or("Pages start at one")?;
    let sources = slice::from_ref(database);
    Ok(Database::compare_position_filtered(
        sources, target, None, san, page, years,
    )?)
}

fn numbers(found: &PositionComparison) -> Vec<u64> {
    found.rows.iter().map(|game| game.row.number).collect()
}

const WHITE: KnownOutcome = KnownOutcome::Decisive {
    winner: Color::White,
};
const BLACK: KnownOutcome = KnownOutcome::Decisive {
    winner: Color::Black,
};

/// The splitmix64 generator, so that every run searches the same games.
struct Random(u64);

impl Random {
    fn below(&mut self, limit: u16) -> usize {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut value = self.0;
        value = (value ^ (value >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        value = (value ^ (value >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        let [first, second, ..] = (value ^ (value >> 31)).to_le_bytes();
        usize::from(u16::from_le_bytes([first, second]) % limit)
    }
}

/// Games with shared openings, repetitions, null moves, comments, variations, set-up positions
/// from both castling modes, unusual dates and texts, and every result.
fn varied_games(count: usize) -> Result<Vec<Game>> {
    let mut random = Random(385);
    (0..count)
        .map(|index| varied_game(index, &mut random))
        .collect()
}

fn varied_game(index: usize, random: &mut Random) -> Result<Game> {
    const CASTLING: &str = "1rk1r3/pppppppp/8/8/8/8/PPPPPPPP/1RK1R3 w";
    let start = match index % 23 {
        4 => position("4k3/8/8/3pP3/8/8/8/4K2R w K d6 0 2", CastlingMode::Standard)?,
        9 | 17 => position(&format!("{CASTLING} EBeb - 0 1"), CastlingMode::Chess960)?,
        // The same squares, but other rights to castle.
        13 => position(&format!("{CASTLING} Eeb - 0 1"), CastlingMode::Chess960)?,
        _ => Chess::new(),
    };
    let mut game = GameBuilder::new(varied_tags(random), start);
    let annotated = index % 11 == 3;
    if annotated {
        game.comment("Before the first move".to_owned());
    }
    if index % 23 == 2 {
        for san in ["Nf3", "Nf6", "Ng1", "Ng8"] {
            game.play(san.parse()?).map_err(|_| "Illegal move")?;
        }
    }
    for ply in 0..random.below(40) {
        if random.below(60) == 0 && game.play_uci(UciMove::Null).is_ok() {
            continue;
        }
        let moves = game.position().legal_moves();
        if moves.is_empty() {
            break;
        }
        // Prefer the same few moves early on, so that games share positions.
        let count = u16::try_from(moves.len())?;
        let mut choice = random.below(count);
        if ply < 8 {
            choice = choice.min(random.below(count)).min(random.below(4));
        }
        let play = |game: &mut GameBuilder, played| {
            game.play_uci(UciMove::from_chess960(played))
                .map_err(|_| "Illegal move")
        };
        play(&mut game, moves[choice])?;
        if annotated && ply % 5 == 1 {
            game.annotate(AnnotationSymbol(1)).map_err(|_| "No move")?;
            game.comment(format!("Comment {ply}"));
            game.begin_variation().map_err(|_| "No variation")?;
            let other = moves[random.below(count)];
            play(&mut game, other)?;
            game.end_variation();
        }
    }
    Ok(game.finish(match random.below(4) {
        0 => WHITE.into(),
        1 => BLACK.into(),
        2 => KnownOutcome::Draw.into(),
        _ => Outcome::Unknown,
    }))
}

fn varied_tags(random: &mut Random) -> Vec<Tag> {
    const DATES: [Option<&str>; 7] = [
        None,
        Some("????.??.??"),
        Some("1998.05.17"),
        Some("2003.??.??"),
        Some("2003.11.02"),
        Some("20\n03"),
        Some("0000.01.01"),
    ];
    const TEXTS: [&str; 6] = ["Åsa Ødegård", "?", "", "Line\r\nbreak\tand tab", "Bo", "Bo"];
    let mut tags = vec![
        tag("Event", TEXTS[random.below(6)]),
        tag("White", TEXTS[random.below(6)]),
        tag("Black", &format!("Player {}", random.below(9))),
    ];
    tags.extend(DATES[random.below(7)].map(|date| tag("Date", date)));
    if random.below(3) == 0 {
        tags.push(tag("ECO", "C42"));
        tags.push(tag("BlackElo", &(2000 + random.below(700)).to_string()));
    }
    if random.below(4) == 0 {
        tags.push(tag("WhiteElo", "2718"));
    }
    tags
}

struct Occurrence {
    row: PgnGameRow,
    year: Option<u16>,
    result: Outcome,
    ply: usize,
    next: Option<(zobrist_core::game::Move, String)>,
}

/// Every first occurrence of every position, found by stepping through the games themselves.
fn occurrences(games: &[Game]) -> HashMap<Chess, Vec<Occurrence>> {
    let mut found: HashMap<Chess, Vec<Occurrence>> = HashMap::new();
    for (number, game) in (1..).zip(games) {
        let mut add = |position: Chess, ply, next| {
            let games = found.entry(position).or_default();
            if games.last().is_none_or(|last| last.row.number != number) {
                games.push(Occurrence {
                    row: PgnGameRow::new(number, game),
                    year: game.tag("Date").and_then(pgn_year),
                    result: game.result(),
                    ply,
                    next,
                });
            }
        };
        let mut end = game.start_position().clone();
        let mut plies = 0;
        for step in game.steps() {
            let next = (step.node().played(), step.notation().to_string());
            add(step.position_before().clone(), plies, Some(next));
            end = step.position_after();
            plies += 1;
        }
        add(end, plies, None);
    }
    found
}

/// What the games themselves say about the next moves, in the order of the answers.
fn count_moves(games: &[&Occurrence]) -> Vec<ComparisonMove> {
    let mut moves: Vec<(ComparisonMove, DatabaseMove)> = Vec::new();
    for game in games {
        let Some((played, san)) = &game.next else {
            continue;
        };
        let known = moves.iter().position(|(row, _)| row.played == *played);
        let index = known.unwrap_or(moves.len());
        if known.is_none() {
            let row = ComparisonMove {
                played: *played,
                san: san.clone(),
                cells: Vec::new(),
            };
            let counts = DatabaseMove {
                san: san.clone(),
                ..DatabaseMove::default()
            };
            moves.push((row, counts));
        }
        let counts = &mut moves[index].1;
        counts.games += 1;
        match game.result {
            Outcome::Known(result) if result == WHITE => counts.white_wins += 1,
            Outcome::Known(result) if result == BLACK => counts.black_wins += 1,
            Outcome::Known(_) => counts.draws += 1,
            Outcome::Unknown => {}
        }
    }
    moves.sort_by(|(_, a), (_, b)| b.games.cmp(&a.games).then_with(|| a.san.cmp(&b.san)));
    let complete = |(mut row, counts): (ComparisonMove, _)| {
        row.cells.push(Some(counts));
        row
    };
    moves.into_iter().map(complete).collect()
}

fn assert_answer(
    database: &Database,
    target: &Chess,
    occurrences: &[Occurrence],
    san: Option<&str>,
    page: usize,
    years: Option<&RangeInclusive<u16>>,
) {
    let within: Vec<_> = occurrences
        .iter()
        .filter(|game| {
            years.is_none_or(|years| game.year.is_some_and(|year| years.contains(&year)))
        })
        .collect();
    let matching: Vec<_> = within
        .iter()
        .filter(|game| san.is_none() || san == game.next.as_ref().map(|(_, san)| san.as_str()))
        .collect();
    let case = format!("{target:?} {san:?} {page} {years:?}");
    let found = search(database, target, san, page, years);
    assert!(found.is_ok(), "{case}");
    let Ok(found) = found else {
        return;
    };
    assert_eq!(found.total, matching.len(), "{case}");
    assert_eq!(found.moves, count_moves(&within), "{case}");
    let expected = matching.iter().skip((page - 1) * 100).take(100);
    assert_eq!(found.rows.len(), expected.len(), "{case}");
    for (row, game) in found.rows.iter().zip(expected) {
        assert_eq!(row.row, game.row, "{case}");
        assert_eq!(row.origins, [(0, game.row.number)], "{case}");
        assert_eq!(row.ply, game.ply, "{case}");
        let next = game.next.as_ref().map(|(_, san)| san);
        assert_eq!(row.san.as_ref(), next, "{case}");
    }
}

#[test]
fn every_position_of_every_game_gets_the_answer_of_a_replay() {
    let directory = Directory::new("replay").unwrap();
    let (path, index) = (directory.0.join("games"), directory.0.join("index"));
    let games = varied_games(450).unwrap();
    store(&path, &games).unwrap();
    write_index(&path, &index).unwrap();
    let mut database = indexed(&path, &index).unwrap();
    let occurrences = occurrences(&games);
    assert!(occurrences.values().any(|games| games.len() > 100));
    for (target, games) in &occurrences {
        assert_answer(&database, target, games, None, 1, None);
        if games.len() > 1 {
            let san = games[0].next.as_ref().map(|(_, san)| san.as_str());
            let pages = games.len().div_ceil(100);
            assert_answer(&database, target, games, None, pages, None);
            assert_answer(&database, target, games, None, pages + 1, None);
            assert_answer(&database, target, games, san, 1, None);
            assert_answer(&database, target, games, san, 1, Some(&(1990..=2003)));
            assert_answer(&database, target, games, None, 1, Some(&(2003..=u16::MAX)));
            assert_answer(&database, target, games, None, 2, Some(&(0..=1998)));
        }
    }
    for absent in ["e4 e5 Nf3 Nf6 Nc3 Bb4 a3 a5 h4", "h4 h5 Rh3"] {
        assert_answer(&database, &after(absent).unwrap(), &[], None, 1, None);
    }
    for (number, game) in (1..).zip(&games) {
        let number = NonZeroU64::new(number).unwrap();
        assert_eq!(database.game(number).unwrap().as_ref(), Some(game));
    }
    assert!(database.game(NonZeroU64::MAX).unwrap().is_none());
}

#[test]
fn common_positions_page_across_many_groups_and_runs_of_games() {
    // The file is written in runs of 16384 games and lists games in groups of 512.
    const GAMES: u64 = 16384 + 700;
    let directory = Directory::new("common").unwrap();
    let (path, index) = (directory.0.join("games"), directory.0.join("index"));
    let old = [("White", "Ada"), ("Date", "1990.01.01")];
    let new = [("White", "Bob"), ("Date", "2020.01.01")];
    let usual = play(&old, "e4 e5", WHITE.into()).unwrap();
    let other = play(&new, "e4 c5", KnownOutcome::Draw.into()).unwrap();
    // It reaches the position after 1. e4 only after 256 knight moves.
    let late = "Nf3 Nf6 Ng1 Ng8 ".repeat(64) + "e4 a6";
    let late = play(&new, &late, BLACK.into()).unwrap();
    let mut writer = DatabaseWriter::create(&path).unwrap();
    for number in 1..=GAMES {
        writer
            .push(match number {
                513 | 16384 | 16385 => &other,
                GAMES => &late,
                _ => &usual,
            })
            .unwrap();
    }
    writer.finish().unwrap();
    write_index(&path, &index).unwrap();
    let database = indexed(&path, &index).unwrap();

    let e4 = after("e4").unwrap();
    let found = search(&database, &e4, None, 6, None).unwrap();
    assert_eq!(found.total, 17084);
    assert_eq!(numbers(&found), (501..=600).collect::<Vec<_>>());
    let counts: Vec<_> = found
        .moves
        .iter()
        .filter_map(|row| row.cells[0].clone())
        .collect();
    let row = |san: &str, games, white_wins, draws, black_wins| DatabaseMove {
        san: san.to_owned(),
        games,
        white_wins,
        draws,
        black_wins,
    };
    assert_eq!(
        counts,
        [
            row("e5", 17080, 17080, 0, 0),
            row("c5", 3, 0, 3, 0),
            row("a6", 1, 0, 0, 1),
        ]
    );
    let last = search(&database, &e4, None, 171, None).unwrap();
    assert_eq!(numbers(&last), (17001..=17084).collect::<Vec<_>>());
    assert_eq!(last.rows[82].ply, 1);
    assert_eq!(last.rows[83].ply, 257);
    assert_eq!(last.rows[83].san.as_deref(), Some("a6"));
    assert_eq!(
        numbers(&search(&database, &e4, None, 172, None).unwrap()),
        []
    );

    let rare = search(&database, &e4, Some("c5"), 1, None).unwrap();
    assert_eq!((rare.total, rare.moves.len()), (3, 3));
    assert_eq!(numbers(&rare), [513, 16384, 16385]);
    let usual = search(&database, &e4, Some("e5"), 6, None).unwrap();
    assert_eq!(
        numbers(&usual)[..13],
        (501..=513)
            .map(|number| number + u64::from(number == 513))
            .collect::<Vec<_>>()
    );
    assert_eq!(
        search(&database, &e4, Some("d5"), 1, None).unwrap().total,
        0
    );

    let recent = search(&database, &e4, None, 1, Some(&(2020..=2020))).unwrap();
    assert_eq!(numbers(&recent), [513, 16384, 16385, 17084]);
    assert_eq!((recent.total, recent.moves.len()), (4, 2));
    let early = search(&database, &e4, Some("e5"), 171, Some(&(1980..=2000))).unwrap();
    assert_eq!(early.total, 17080);
    assert_eq!(numbers(&early), (17004..=17083).collect::<Vec<_>>());
}

#[test]
fn searches_across_collections_agree_with_and_without_an_index() {
    let directory = Directory::new("sources").unwrap();
    let paths = ["first", "second"].map(|name| directory.0.join(name));
    let games = varied_games(300).unwrap();
    store(&paths[0], &games[..200]).unwrap();
    store(&paths[1], &games[120..]).unwrap();
    let plain = paths.each_ref().map(|path| Database::open(path).unwrap());
    let with_index = paths.each_ref().map(|path| {
        let index = path.with_extension("index");
        write_index(path, &index).unwrap();
        indexed(path, &index).unwrap()
    });
    let mixed = [with_index[0].clone(), plain[1].clone()];
    for (target, found) in occurrences(&games) {
        if found.len() < 2 {
            continue;
        }
        for source in [None, Some(1)] {
            let answer = |sources: &[Database]| {
                let page = NonZeroUsize::MIN;
                let found = Database::compare_position(sources, &target, source, None, page);
                format!("{:?}", found.unwrap())
            };
            let expected = answer(&plain);
            assert!(answer(&with_index) == expected, "{target:?} {source:?}");
            assert!(answer(&mixed) == expected, "{target:?} {source:?}");
        }
    }
}

#[test]
fn game_lists_agree_with_and_without_an_index() {
    let directory = Directory::new("lists").unwrap();
    let (path, index) = (directory.0.join("games"), directory.0.join("index"));
    let games = varied_games(450).unwrap();
    store(&path, &games[..317]).unwrap();
    write_index(&path, &index).unwrap();
    store(&directory.0.join("more"), &games).unwrap();
    for (path, count) in [(&path, 317), (&directory.0.join("more"), 450)] {
        let mut plain = Database::open(path).unwrap();
        let mut database = indexed(path, &index).unwrap();
        let sorts = [
            GameColumn::Number,
            GameColumn::White,
            GameColumn::Black,
            GameColumn::Result,
            GameColumn::Date,
            GameColumn::Event,
        ];
        let filters: [[Option<&str>; 4]; 6] = [
            [None; 4],
            [Some("ødeg"), None, None, None],
            [Some("player 3"), Some("BO"), None, None],
            [None, None, Some("2003"), None],
            [None, None, None, Some("1/2-1/2")],
            [Some("nobody"), None, None, None],
        ];
        for ((sort, descending), [player, event, year, result]) in sorts
            .into_iter()
            .flat_map(|sort| [(sort, false), (sort, true)])
            .flat_map(|order| filters.map(|filter| (order, filter)))
        {
            let query = GameQuery {
                player: player.map(str::to_owned),
                event: event.map(str::to_owned),
                year: year.map(str::to_owned),
                result: result.map(str::to_owned),
                sort,
                descending,
            };
            for page in [None, Some(1), Some(2), Some(4), Some(6)] {
                let page = page.and_then(NonZeroUsize::new);
                let expected = plain.query(&query, page).unwrap();
                let found = database.query(&query, page).unwrap();
                assert_eq!(found.total, expected.total, "{query:?} {page:?}");
                assert_eq!(found.rows, expected.rows, "{query:?} {page:?}");
            }
        }
        let all = database.query(&GameQuery::default(), None).unwrap();
        assert_eq!(all.total, count);
        let rows = (1..).zip(&games[..count]);
        let expected: Vec<_> = rows.map(|(n, game)| PgnGameRow::new(n, game)).collect();
        assert_eq!(all.rows, expected);
        for (number, game) in (1..).zip(&games[..count]) {
            let found = database.game(NonZeroU64::new(number).unwrap()).unwrap();
            assert!(found.as_ref() == Some(game), "game {number}");
        }
        let odd = |row: &PgnGameRow| row.number % 2 == 1;
        let page = NonZeroUsize::new(2);
        let odd = database.query_filtered(&GameQuery::default(), page, odd);
        let odd = odd.unwrap();
        assert_eq!(odd.total, count.div_ceil(2));
        assert_eq!(odd.rows[0].number, 201);
    }
}

#[test]
fn games_added_later_are_found_until_there_are_too_many() {
    let directory = Directory::new("added").unwrap();
    let (path, index) = (directory.0.join("games"), directory.0.join("index"));
    let mut games = varied_games(112).unwrap();
    store(&path, &games[..100]).unwrap();
    write_index(&path, &index).unwrap();
    for game in &games[100..] {
        append_database_game(&path, game).unwrap();
    }
    let mut database = indexed(&path, &index).unwrap();
    for (target, games) in &occurrences(&games) {
        let san = games[0].next.as_ref().map(|(_, san)| san.as_str());
        assert_answer(&database, target, games, None, 1, None);
        assert_answer(&database, target, games, san, 1, Some(&(1990..=2003)));
        assert_answer(&database, target, games, None, 2, None);
    }
    for number in [1, 100, 101, 112] {
        let game = database.game(NonZeroU64::new(number).unwrap()).unwrap();
        assert_eq!(
            game.as_ref(),
            Some(&games[usize::try_from(number).unwrap() - 1])
        );
    }

    // Other games are never taken for a later state of these.
    let replaced = directory.0.join("replaced");
    games[50] = play(&[], "d4 d5", Outcome::Unknown).unwrap();
    store(&replaced, &games).unwrap();
    let mut database = Database::open(&replaced).unwrap();
    assert!(!database.use_position_index(&index).unwrap());
    let shorter = directory.0.join("shorter");
    store(&shorter, &games[..99]).unwrap();
    let mut database = Database::open(&shorter).unwrap();
    assert!(!database.use_position_index(&index).unwrap());
    assert_eq!(
        search(&database, &after("d4").unwrap(), None, 1, None)
            .unwrap()
            .rows[0]
            .row
            .number,
        51
    );

    let many = directory.0.join("many");
    let game = play(&[], "e4", Outcome::Unknown).unwrap();
    store(&many, &vec![game.clone(); 3]).unwrap();
    write_index(&many, &index).unwrap();
    for (count, usable) in [(10_003, true), (10_004, false)] {
        let path = directory.0.join(count.to_string());
        store(&path, &vec![game.clone(); count]).unwrap();
        let mut database = Database::open(&path).unwrap();
        assert_eq!(database.use_position_index(&index).unwrap(), usable);
        let found = search(&database, &after("e4").unwrap(), None, 101, None).unwrap();
        assert_eq!(found.total, count);
        assert_eq!(found.rows[0].row.number, 10_001);
    }
}

#[test]
fn an_added_game_gives_the_same_file_as_writing_all_games_at_once() {
    let directory = Directory::new("append").unwrap();
    let games = varied_games(90).unwrap();
    let whole = directory.0.join("whole");
    for first in [0, 1, 40] {
        for with_index in [false, true] {
            let path = directory.0.join(format!("{first}-{with_index}"));
            store(&path, &games[..first]).unwrap();
            if with_index {
                write_index(&path, &position_index_path(&path)).unwrap();
            }
            for (number, game) in (1..).zip(&games).skip(first) {
                assert_eq!(append_database_game(&path, game).unwrap().number, number);
            }
            fs::remove_file(&whole).ok();
            store(&whole, &games).unwrap();
            assert!(fs::read(&path).unwrap() == fs::read(&whole).unwrap());
        }
    }
}

#[test]
fn damage_never_changes_an_answer() {
    let directory = Directory::new("damaged").unwrap();
    let (path, index) = (directory.0.join("games"), directory.0.join("index"));
    let games: Vec<_> = (0..40)
        .map(|number| {
            let moves = if number < 36 { "e4 e5" } else { "d4 d5" };
            let white = format!("Player {}", number / 7);
            play(
                &[("White", white.as_str()), ("Date", "2001.01.01")],
                moves,
                WHITE.into(),
            )
            .unwrap()
        })
        .collect();
    store(&path, &games).unwrap();
    write_index(&path, &index).unwrap();
    let bytes = fs::read(&index).unwrap();
    let mut file = File::options().write(true).open(&index).unwrap();
    let mut write = |offset, byte| {
        file.seek(SeekFrom::Start(offset)).unwrap();
        file.write_all(&[byte]).unwrap();
    };
    let targets = ["e4", "d4", "d4 d5", "e4 e5 Nf3"].map(|moves| after(moves).unwrap());
    let years = 2000..=2002;
    let plain = Database::open(&path).unwrap();
    let by_name = GameQuery {
        player: Some("er 5".to_owned()),
        ..GameQuery::default()
    };
    let answers = |database: &Database| {
        let mut list = database.clone();
        let named = list.query(&by_name, None).unwrap();
        let page = list.query(&GameQuery::default(), Some(NonZeroUsize::MIN));
        let positions = targets.each_ref().map(|target| {
            let all = search(database, target, None, 1, None).unwrap();
            format!(
                "{all:?} {:?}",
                search(database, target, None, 1, Some(&years)).unwrap()
            )
        });
        format!("{named:?} {:?} {positions:?}", page.unwrap())
    };
    let expected = answers(&plain);
    let mut noticed = 0;
    for (offset, byte) in (0..).zip(&bytes) {
        write(offset, byte ^ 1);
        let mut database = plain.clone();
        if database.use_position_index(&index).unwrap() {
            assert!(answers(&database) == expected, "changed byte {offset}");
            let game = database.game(NonZeroU64::new(37).unwrap()).unwrap();
            assert_eq!(game.as_ref(), Some(&games[36]), "changed byte {offset}");
        } else {
            noticed += 1;
        }
        write(offset, *byte);
    }
    // The header, both directories and the footer are read at once: 12 bytes, 3 and 256 numbers
    // of 8 bytes, and 140 bytes.
    assert_eq!(noticed, 12 + 259 * 8 + 140);
    for length in (0..bytes.len() as u64).rev() {
        file.set_len(length).unwrap();
        let mut database = plain.clone();
        assert!(
            !database.use_position_index(&index).unwrap(),
            "cut at {length}"
        );
    }
}

#[test]
fn many_callers_share_one_index() {
    let directory = Directory::new("callers").unwrap();
    let (path, index) = (directory.0.join("games"), directory.0.join("index"));
    let games = varied_games(400).unwrap();
    store(&path, &games).unwrap();
    write_index(&path, &index).unwrap();
    let database = indexed(&path, &index).unwrap();
    let occurrences = occurrences(&games);
    thread::scope(|scope| {
        for caller in 0..8 {
            let (database, occurrences) = (database.clone(), &occurrences);
            scope.spawn(move || {
                for (target, games) in occurrences.iter().skip(caller).step_by(8) {
                    assert_answer(&database, target, games, None, 1, None);
                    let years = Some(&(1998..=1998));
                    assert_answer(&database, target, games, None, 1, years);
                }
            });
        }
    });
}

#[test]
fn an_index_replaces_the_previous_one_only_when_it_is_complete() {
    let directory = Directory::new("publication").unwrap();
    let (path, index) = (directory.0.join("games"), directory.0.join("index"));
    store(&path, &varied_games(20).unwrap()).unwrap();
    let mut database = Database::open(&path).unwrap();
    assert!(!database.use_position_index(&index).unwrap());
    fs::write(&index, "an earlier file").unwrap();
    assert!(!database.use_position_index(&index).unwrap());

    let abandoned = PendingWrite::default();
    abandoned.abandon();
    let error = database
        .write_position_index(&index, &abandoned)
        .unwrap_err();
    assert_eq!(error.kind(), io::ErrorKind::Interrupted);
    assert_eq!(fs::read(&index).unwrap(), b"an earlier file");
    assert_eq!(fs::read_dir(&directory.0).unwrap().count(), 2);

    let before = fs::read(&path).unwrap();
    write_index(&path, &index).unwrap();
    assert!(database.use_position_index(&index).unwrap());
    assert_eq!(fs::read(&path).unwrap(), before);
    assert_eq!(fs::read_dir(&directory.0).unwrap().count(), 2);
}

#[test]
fn an_illegal_move_gets_no_index() {
    let directory = Directory::new("illegal").unwrap();
    let (path, index) = (directory.0.join("games"), directory.0.join("index"));
    let mut bytes = include_bytes!("fixtures/clean.zobrist").to_vec();
    let table = bytes.len() - 172;
    let entry = table + 24;
    let offset = u64::from_le_bytes(bytes[entry + 4..entry + 12].try_into().unwrap());
    let start = usize::try_from(offset).unwrap();
    // e2 to e5, with both checksums updated.
    bytes[start..start + 2].copy_from_slice(&0x090c_u16.to_le_bytes());
    let checksum = crc32fast::hash(&bytes[start..start + 22]);
    bytes[entry + 20..entry + 24].copy_from_slice(&checksum.to_le_bytes());
    let checksum = crc32fast::hash(&bytes[table..table + 168]);
    bytes[table + 168..].copy_from_slice(&checksum.to_le_bytes());
    fs::write(&path, &bytes).unwrap();
    let database = Database::open(&path).unwrap();
    let error = database
        .write_position_index(&index, &PendingWrite::default())
        .unwrap_err();
    assert_eq!(error.kind(), io::ErrorKind::InvalidData);
    assert_eq!(fs::read_dir(&directory.0).unwrap().count(), 1);
}

#[test]
fn an_empty_collection_and_the_fixture_have_the_documented_layout() {
    let directory = Directory::new("layout").unwrap();
    let (path, index) = (directory.0.join("games"), directory.0.join("index"));
    store(&path, &[]).unwrap();
    write_index(&path, &index).unwrap();
    let database = indexed(&path, &index).unwrap();
    assert_eq!(
        search(&database, &Chess::new(), None, 1, None)
            .unwrap()
            .total,
        0
    );
    // 256 buckets without entries, one number for the end of the cards and 256 for the buckets.
    assert_eq!(
        fs::read(&index).unwrap().len(),
        12 + 256 * 6 + 257 * 8 + 140
    );

    fs::write(&path, include_bytes!("fixtures/clean.zobrist")).unwrap();
    write_index(&path, &index).unwrap();
    let bytes = fs::read(&index).unwrap();
    assert_eq!(bytes[..12], *b"ZOBPOSI\0\x02\0\0\0");
    // Raise the format version whenever this changes.
    assert_eq!(
        (bytes.len(), crc32fast::hash(&bytes)),
        (3917, 2_320_016_302)
    );
}
