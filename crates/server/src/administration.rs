//! What an administrator can see and decide about the accounts of the server.

use axum::extract::rejection::{JsonRejection, PathRejection};
use axum::extract::{Path, Request, State};
use axum::http::StatusCode;
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, put};
use axum::{Extension, Json, Router};
use tokio::task::spawn_blocking;

use crate::storage::{Refusal, Register, Standing, Storage};
use crate::{ApiError, User};

const NOT_FOUND: ApiError = ApiError(StatusCode::NOT_FOUND, "Account not found.");
const FAILED: ApiError = ApiError(
    StatusCode::INTERNAL_SERVER_ERROR,
    "Cannot change the account.",
);

pub(super) fn routes(storage: Storage) -> Router {
    Router::new()
        .route("/admin/accounts", get(list))
        .route("/admin/accounts/{id}", put(decide))
        .route_layer(middleware::from_fn_with_state(storage.clone(), authorize))
        .with_state(storage)
}

pub(super) async fn authorize(
    State(storage): State<Storage>,
    Extension(user): Extension<User>,
    request: Request,
    next: Next,
) -> Response {
    if storage.is_administrator(&user.id) {
        next.run(request).await
    } else {
        ApiError(StatusCode::FORBIDDEN, "Only for administrators.").into_response()
    }
}

async fn list(State(storage): State<Storage>) -> Json<Register> {
    Json(storage.register())
}

async fn decide(
    State(storage): State<Storage>,
    Extension(user): Extension<User>,
    id: Result<Path<String>, PathRejection>,
    standing: Result<Json<Standing>, JsonRejection>,
) -> Result<Json<Register>, ApiError> {
    let Path(id) = id.map_err(|_| NOT_FOUND)?;
    let Json(standing) =
        standing.map_err(|error| ApiError(error.status(), "Invalid account state."))?;
    spawn_blocking(move || {
        storage.decide(&user.id, &id, standing)?;
        Ok(Json(storage.register()))
    })
    .await
    .map_err(|_| FAILED)?
    .map_err(|refusal| match refusal {
        Refusal::Unknown => NOT_FOUND,
        Refusal::Administrator => ApiError(
            StatusCode::CONFLICT,
            "An administrator cannot be blocked here.",
        ),
        Refusal::Decided => ApiError(
            StatusCode::BAD_REQUEST,
            "An account can only be active or blocked.",
        ),
        Refusal::Total => ApiError(
            StatusCode::CONFLICT,
            "The server does not have this much storage left to give.",
        ),
        Refusal::Failed => FAILED,
    })
}
