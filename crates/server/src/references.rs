use std::num::{NonZeroU64, NonZeroUsize};

use axum::extract::rejection::{PathRejection, QueryRejection};
use axum::extract::{Path, Query};
use axum::http::StatusCode;
use axum::routing::get;
use axum::{Extension, Json, Router};
use serde::{Deserialize, Serialize};
use tokio::task::spawn_blocking;
use zobrist_core::game::{GameBuilder, Move};
use zobrist_core::pgn;
use zobrist_core::rules::{CastlingRules, ChessPosition, Coordinates, WrittenPosition};
use zobrist_store::{Database, PgnGameRow, pgn_year};

use crate::{ApiError, User};

const MISSING_COLLECTION: ApiError = ApiError(StatusCode::NOT_FOUND, "Collection not found.");
const READ_ERROR: ApiError = ApiError(StatusCode::INTERNAL_SERVER_ERROR, "Cannot read collection.");

pub(super) fn routes() -> Router {
    Router::new()
        .route("/collections/{id}/position", get(position))
        .route("/collections/{id}/games/{number}", get(game))
}

fn fen(position: &ChessPosition) -> String {
    position.written().to_string()
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Search {
    fen: Option<String>,
    page: Option<NonZeroUsize>,
}

#[derive(Serialize)]
struct Matches {
    fen: String,
    moves: Vec<Continuation>,
    games: Vec<MatchingGame>,
    total: usize,
}

#[derive(Serialize)]
struct Continuation {
    san: String,
    fen: String,
    games: usize,
    white: usize,
    draws: usize,
    black: usize,
}

#[derive(Serialize)]
struct MatchingGame {
    number: u64,
    white: String,
    black: String,
    result: String,
    event: String,
    year: Option<u16>,
    ply: usize,
}

async fn position(
    Extension(user): Extension<User>,
    path: Result<Path<String>, PathRejection>,
    query: Result<Query<Search>, QueryRejection>,
) -> Result<Json<Matches>, ApiError> {
    let Path(id) = path.map_err(|_| MISSING_COLLECTION)?;
    let database = user.database(&id).ok_or(MISSING_COLLECTION)?;
    let Query(search) =
        query.map_err(|_| ApiError(StatusCode::BAD_REQUEST, "Invalid position query."))?;
    let page = search.page.unwrap_or(NonZeroUsize::MIN);
    let target = match search.fen {
        None => ChessPosition::default(),
        Some(text) => text
            .parse::<WrittenPosition>()
            .ok()
            .filter(|parsed| parsed.to_string() == text)
            .and_then(|parsed| parsed.check(CastlingRules::Chess960, &[]).ok())
            .ok_or(ApiError(StatusCode::BAD_REQUEST, "Invalid FEN."))?,
    };

    spawn_blocking(move || {
        let matches = Database::compare_position(&[database], &target, None, None, page)
            .map_err(|_| READ_ERROR)?;
        if page.get() > 1 && matches.rows.is_empty() {
            return Err(ApiError(StatusCode::BAD_REQUEST, "Page out of range."));
        }
        let mut moves = Vec::with_capacity(matches.moves.len());
        for row in matches.moves {
            let counts = row.cells.into_iter().next().flatten().ok_or(READ_ERROR)?;
            let mut line = GameBuilder::new(Vec::new(), target.clone());
            let played = match row.played {
                Move::Legal(legal) => Coordinates::of(legal, CastlingRules::Chess960),
                Move::Null => Coordinates::Pass,
            };
            line.play_uci(played).map_err(|_| READ_ERROR)?;
            moves.push(Continuation {
                san: row.san,
                fen: fen(line.position()),
                games: counts.games,
                white: counts.white_wins,
                draws: counts.draws,
                black: counts.black_wins,
            });
        }
        let games = matches
            .rows
            .into_iter()
            .map(|game| MatchingGame {
                number: game.row.number,
                white: game.row.white,
                black: game.row.black,
                result: game.row.result,
                event: game.row.event,
                year: pgn_year(&game.row.date),
                ply: game.ply,
            })
            .collect();
        Ok(Json(Matches {
            fen: fen(&target),
            moves,
            games,
            total: matches.total,
        }))
    })
    .await
    .map_err(|_| READ_ERROR)?
}

#[derive(Serialize)]
struct GameDetails {
    white: String,
    black: String,
    result: String,
    event: String,
    pgn: String,
    positions: Vec<Position>,
}

#[derive(Serialize)]
struct Position {
    fen: String,
    san: String,
}

async fn game(
    Extension(user): Extension<User>,
    path: Result<Path<(String, NonZeroU64)>, PathRejection>,
) -> Result<Json<GameDetails>, ApiError> {
    let Path((id, number)) =
        path.map_err(|_| ApiError(StatusCode::BAD_REQUEST, "Invalid game number."))?;
    let mut database = user.database(&id).ok_or(MISSING_COLLECTION)?;
    spawn_blocking(move || {
        let game = database
            .game(number)
            .map_err(|_| READ_ERROR)?
            .ok_or(ApiError(StatusCode::NOT_FOUND, "Game not found."))?;
        let row = PgnGameRow::new(number.get(), &game);
        let mut bytes = Vec::new();
        pgn::write_game(&game, &mut bytes).map_err(|_| READ_ERROR)?;
        let mut positions = vec![Position {
            fen: fen(game.start_position()),
            san: String::new(),
        }];
        positions.extend(game.steps().map(|step| Position {
            fen: fen(&step.position_after()),
            san: step.notation(),
        }));
        Ok(Json(GameDetails {
            white: row.white,
            black: row.black,
            result: row.result,
            event: row.event,
            pgn: String::from_utf8(bytes).map_err(|_| READ_ERROR)?,
            positions,
        }))
    })
    .await
    .map_err(|_| READ_ERROR)?
}
