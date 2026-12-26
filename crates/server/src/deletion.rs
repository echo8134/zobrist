//! Deleting an account with everything that the server keeps about it, for an administrator and for
//! the players themselves.

use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::delete;
use axum::{Extension, Json, Router};
use serde_json::{Value, json};
use tokio::task::spawn_blocking;

use crate::activity::Activity;
use crate::engine::{Remote, SignIn};
use crate::feedback::Feedback;
use crate::storage::{Refusal, Storage};
use crate::workos::now;
use crate::{ApiError, User};

#[derive(Clone)]
pub(super) struct Deletion {
    pub(super) storage: Storage,
    pub(super) activity: Activity,
    pub(super) engine: Remote,
    pub(super) feedback: Feedback,
}

pub(super) fn routes(deletion: Deletion) -> Router {
    Router::new()
        .route("/me", delete(delete_own))
        .with_state(deletion)
}

async fn delete_own(
    State(deletion): State<Deletion>,
    Extension(user): Extension<User>,
    Extension(sign_in): Extension<SignIn>,
) -> Response {
    spawn_blocking(move || deletion.run_own(&user.id, &sign_in, now()))
        .await
        .unwrap_or(Err(OwnRefusal::Storage(Refusal::Failed)))
        .into_response()
}

impl Deletion {
    /// The administrator or the player `by` deletes the account.
    pub(super) fn run(&self, by: &str, id: &str) -> Result<(), Refusal> {
        let writing = self.activity.writing();
        let deleted = self.storage.remove(by, id, || {
            self.feedback
                .ask_to_check_notes(id)
                .map_err(|_| Refusal::Failed)?;
            self.engine.forget(id).map_err(|_| Refusal::Failed)?;
            self.activity.forget(id).map_err(|_| Refusal::Failed)
        })?;
        drop(writing);
        // The account is gone, also if one of these fails. Then the notes go when an administrator
        // opens the cases, and the files at the next start.
        drop(self.feedback.forget_deleted_accounts());
        drop(deleted);
        Ok(())
    }

    /// Asks for a recent sign-in, because an open browser alone does not show who sits there. Its
    /// session goes with the account, so the answer says where to end the one at the sign-in
    /// service.
    pub(super) fn run_own(
        &self,
        id: &str,
        sign_in: &SignIn,
        now: u64,
    ) -> Result<Json<Value>, OwnRefusal> {
        // Another sign-in would not help an account that nobody can delete here.
        self.storage.deletable(id, id)?;
        let sign_out = sign_in.recent(now).ok_or(OwnRefusal::OldSignIn)?;
        self.run(id, id)?;
        Ok(Json(json!({"signOut":sign_out})))
    }
}

pub(super) enum OwnRefusal {
    OldSignIn,
    Storage(Refusal),
}

impl From<Refusal> for OwnRefusal {
    fn from(refusal: Refusal) -> Self {
        Self::Storage(refusal)
    }
}

impl IntoResponse for OwnRefusal {
    fn into_response(self) -> Response {
        match self {
            Self::OldSignIn => {
                let error = "Sign in again to delete your account.";
                let body = Json(json!({"error":error,"code":"signInAgain"}));
                return (StatusCode::FORBIDDEN, body).into_response();
            }
            Self::Storage(Refusal::Administrator) => ApiError(
                StatusCode::CONFLICT,
                "An administrator cannot be deleted here.",
            ),
            Self::Storage(Refusal::Configured) => ApiError(
                StatusCode::CONFLICT,
                "The configuration of the server names this account, so it cannot be deleted here.",
            ),
            Self::Storage(_) => ApiError(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Your account was not deleted. Try again.",
            ),
        }
        .into_response()
    }
}
