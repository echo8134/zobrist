//! Zobrist sign-in, the linked Lichess account and its public game downloads.

use std::io;
use std::path::{Path, PathBuf};

use std::sync::Mutex;
use std::thread::JoinHandle;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{Manager as _, Window};
use ts_rs::TS;
use zobrist_online::{
    LichessSignIn, SignInControl, SignInOutcome, WITHDRAW_MANUALLY, revoke_grant,
};

use super::file_collection::{
    history_at, list_recovery, lock_collection, publish_collection, read_list,
};
use super::local_library::{LibraryResult, plain};
use super::workos::{ZobristAccount, ZobristAction};
use super::{ExplorerQuery, Response, RunningWrite, SharedGames, explorer::ExplorerTarget};

/// Actions on this device's link to Lichess.
#[derive(Deserialize, TS)]
pub enum LichessAction {
    /// Read the current state, including the outcome of a pending attempt.
    State,
    /// Start sign-in in the browser.
    Connect,
    /// Stop waiting for the browser.
    Cancel,
    /// Remove the grant from this device and withdraw it at Lichess.
    Disconnect,
}

/// What the account row can show the player.
#[derive(Debug, PartialEq, Eq, Serialize, TS)]
#[serde(tag = "state")]
pub enum LichessRow {
    /// The player may connect an account.
    NotConnected,
    /// The browser has the authorization address.
    Waiting,
    /// Lichess identified the player.
    Connected {
        /// The name supplied by the site.
        name: String,
    },
    /// The player may connect again after reading this message.
    Refused {
        /// A message without any credentials.
        message: String,
    },
}

/// Operations on the Zobrist session and the independent Lichess connection.
#[derive(Deserialize, TS)]
#[serde(tag = "type")]
pub enum AccountRequest {
    /// Inspect or change the Zobrist session.
    ZobristAccount {
        /// The player's action.
        action: ZobristAction,
    },
    /// Inspect or change the connection.
    LichessAccount {
        /// The player's action.
        action: LichessAction,
    },
    /// Look up the current position using the saved grant.
    LookupExplorer(#[ts(as = "super::explorer::ExplorerFields")] ExplorerQuery),
    /// Download a single example and open it at this position.
    OpenExplorerGame(ExplorerTarget),
    /// Append public games for the saved name and keep the previous PGN.
    DownloadLichessGames {
        /// The saved name shown when the player chose Download.
        name: String,
        /// First UTC date, inclusive.
        from: String,
        /// Last UTC date, inclusive.
        to: String,
        /// The local destination from the PGN picker.
        path: PathBuf,
    },
}

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Accounts {
    lichess: Option<StoredGrant>,
}

#[derive(Serialize, Deserialize)]
struct StoredGrant {
    #[serde(deserialize_with = "required_text")]
    id: String,
    #[serde(deserialize_with = "required_text")]
    username: String,
    #[serde(deserialize_with = "required_text")]
    token: String,
}

fn required_text<'de, D: serde::Deserializer<'de>>(field: D) -> Result<String, D::Error> {
    let value = String::deserialize(field)?;
    if value.is_empty() {
        return Err(serde::de::Error::custom("Incomplete Lichess grant."));
    }
    Ok(value)
}

const DID_NOT_CONNECT: &str = "Lichess did not connect the account.";

/// The single sign-in shared by all requests in this app instance.
#[derive(Default)]
pub struct AccountConnection(Mutex<Activity>, Mutex<Option<(PathBuf, [u8; 32])>>);

#[derive(Default)]
enum Activity {
    #[default]
    Idle,
    Running {
        control: SignInControl,
        worker: JoinHandle<io::Result<SignInOutcome>>,
    },
    Notice(String),
}

impl AccountRequest {
    /// Answers in a blocking worker, using the app's local data folder.
    pub fn answer(self, window: &Window, write: Option<&RunningWrite>) -> io::Result<Response> {
        let directory = window
            .path()
            .app_local_data_dir()
            .map_err(io::Error::other)?;
        match self {
            Self::ZobristAccount { action } => {
                let account = window.state::<ZobristAccount>();
                let window = window.clone();
                let row = account.apply(action, open_browser, move || {
                    drop(window.unminimize());
                    drop(window.set_focus());
                })?;
                Ok(Response::ZobristAccount { row })
            }
            Self::LichessAccount { action } => {
                let connection = window.state::<AccountConnection>();
                let row = connection.apply(action, &directory, &window.config().identifier)?;
                Ok(Response::LichessAccount { row })
            }
            Self::OpenExplorerGame(target) => Ok(Response::OpenExplorerGame {
                answer: target.open(
                    &window.state::<SharedGames>(),
                    &directory,
                    zobrist_online::fetch_explorer_game,
                ),
            }),
            Self::LookupExplorer(query) => Ok(Response::LookupExplorer {
                answer: query.lookup(
                    &window.state::<SharedGames>(),
                    &directory,
                    zobrist_online::lookup_explorer,
                ),
            }),
            Self::DownloadLichessGames {
                name,
                from,
                to,
                path,
            } => {
                if read(&directory.join("accounts.json"))?
                    .lichess
                    .as_ref()
                    .map(|account| account.username.as_str())
                    != Some(&name)
                {
                    return Err(io::Error::other(
                        "The connected Lichess account changed. Reopen User to download games.",
                    ));
                }
                let file_name = path
                    .file_name()
                    .ok_or_else(|| io::Error::other("Choose a PGN file."))?;
                let standalone = RunningWrite::default();
                let (added, warning) = zobrist_online::download_player_games_for_task(
                    &name,
                    &from,
                    &to,
                    &path,
                    Some(history_at(&directory)),
                    write.unwrap_or(&standalone).permission(),
                )
                .map_err(io::Error::other)?;
                Ok(Response::DownloadLichessGames {
                    added,
                    file: file_name.to_string_lossy().into_owned(),
                    warning,
                })
            }
        }
    }
}

impl AccountConnection {
    pub(super) fn import(
        &self,
        source: &Path,
        directory: &Path,
        confirm: bool,
    ) -> io::Result<LibraryResult> {
        use sha2::{Digest as _, Sha256};
        use std::fs;

        let activity = self
            .0
            .lock()
            .map_err(|_| io::Error::other(DID_NOT_CONNECT))?;
        if matches!(*activity, Activity::Running { .. }) {
            return Err(io::Error::other(
                "Finish or cancel the sign-in on User first.",
            ));
        }
        let mut selection = self
            .1
            .lock()
            .map_err(|_| io::Error::other(DID_NOT_CONNECT))?;
        let previous = selection.take();
        let _lock = lock_collection(directory, "accounts.lock")?;
        let target = directory.join("accounts.json");
        let mut record: serde_json::Map<String, serde_json::Value> = if plain(&target, false)? {
            serde_json::from_slice(&fs::read(&target)?)
                .map_err(|_| io::Error::other("Recover your account file first."))?
        } else {
            serde_json::Map::new()
        };
        if record.get("lichess").is_some_and(|value| !value.is_null()) {
            return Err(io::Error::other(
                "Your account file already contains data. Check User before importing.",
            ));
        }
        let path = source.join("accounts.json");
        let unavailable = || io::Error::other("No readable Lichess connection in this profile.");
        if !plain(&path, false)? {
            return Err(unavailable());
        }
        let bytes = fs::read(&path).map_err(|_| unavailable())?;
        let accounts: Accounts = serde_json::from_slice(&bytes).map_err(|_| unavailable())?;
        let grant = accounts.lichess.ok_or_else(unavailable)?;
        let version = (path, Sha256::digest(&bytes).into());
        if !confirm {
            *selection = Some(version);
            return Ok(LibraryResult::Confirm {
                name: grant.username,
            });
        }
        if previous != Some(version) {
            return Err(io::Error::other(
                "The selection changed. Review the connection again.",
            ));
        }
        // A pre-OAuth file may still carry the player's old display name.
        if record.is_empty() {
            publish_collection(
                &target,
                &Accounts {
                    lichess: Some(grant),
                },
            )?;
        } else {
            record.insert("lichess".to_owned(), serde_json::to_value(grant)?);
            publish_collection(&target, &record)?;
        }
        Ok(LibraryResult::Message { text: "Connection imported. Open User to check it. Disconnecting also revokes access for the original grant.".to_owned() })
    }

    fn apply(
        &self,
        action: LichessAction,
        directory: &Path,
        client_id: &str,
    ) -> io::Result<LichessRow> {
        let mut activity = self
            .0
            .lock()
            .map_err(|_| io::Error::other(DID_NOT_CONNECT))?;
        if let Activity::Running { control, worker } = &*activity {
            let cancelling = matches!(action, LichessAction::Cancel) && control.cancel();
            if !worker.is_finished() && !cancelling {
                return Ok(LichessRow::Waiting);
            }
            if let Activity::Running { worker, .. } = std::mem::take(&mut *activity) {
                let outcome = worker
                    .join()
                    .map_err(|_| io::Error::other(DID_NOT_CONNECT))??;
                *activity = match outcome {
                    SignInOutcome::WithdrawManually => {
                        Activity::Notice(format!("{DID_NOT_CONNECT} {WITHDRAW_MANUALLY}"))
                    }
                    SignInOutcome::NotConnected if !cancelling => {
                        Activity::Notice(DID_NOT_CONNECT.to_owned())
                    }
                    SignInOutcome::Connected | SignInOutcome::NotConnected => Activity::Idle,
                };
            }
        }
        let account = read(&directory.join("accounts.json"))?.lichess;
        match (action, account) {
            (LichessAction::Disconnect, Some(account)) => {
                save(directory, None)?;
                *activity = if revoke_grant(&account.token).is_ok() {
                    Activity::Idle
                } else {
                    Activity::Notice(format!("Removed from this device. {WITHDRAW_MANUALLY}"))
                };
            }
            (_, Some(account)) => {
                return Ok(LichessRow::Connected {
                    name: account.username,
                });
            }
            (LichessAction::Connect, None) => {
                let attempt = LichessSignIn::listen(client_id)?;
                let address = attempt
                    .browser_address()
                    .map_err(|_| io::Error::other(DID_NOT_CONNECT))?;
                open_browser(address.as_str())?;
                let control = attempt.control();
                let directory = directory.to_owned();
                let worker = std::thread::spawn(move || {
                    attempt.finish(Duration::from_secs(300), |grant| {
                        save(
                            &directory,
                            Some(StoredGrant {
                                id: grant.id.clone(),
                                username: grant.username.clone(),
                                token: grant.token.clone(),
                            }),
                        )
                    })
                });
                *activity = Activity::Running { control, worker };
                return Ok(LichessRow::Waiting);
            }
            (_, None) => {}
        }
        Ok(if let Activity::Notice(message) = &*activity {
            LichessRow::Refused {
                message: message.clone(),
            }
        } else {
            LichessRow::NotConnected
        })
    }
}

fn open_browser(address: &str) -> io::Result<()> {
    #[cfg(feature = "webdriver")]
    if let Some(directory) = std::env::var_os("ZOBRIST_TEST_BROWSER_DIR") {
        use std::io::Write as _;
        let mut browser = std::fs::File::options()
            .create(true)
            .append(true)
            .open(Path::new(&directory).join("browser-addresses"))?;
        return writeln!(browser, "{address}");
    }
    open::that_detached(address).map_err(|_| io::Error::other("Could not open the browser."))
}

fn read(path: &Path) -> io::Result<Accounts> {
    read_list(
        path,
        "the account list",
        &list_recovery("PGN files and online accounts", "User"),
        |bytes| Ok(serde_json::from_slice(bytes)?),
    )
}

pub(super) fn explorer_token(directory: &Path) -> io::Result<Option<String>> {
    Ok(read(&directory.join("accounts.json"))?
        .lichess
        .map(|account| account.token))
}

fn save(directory: &Path, lichess: Option<StoredGrant>) -> io::Result<()> {
    let _lock = lock_collection(directory, "accounts.lock")?;
    let path = directory.join("accounts.json");
    let mut accounts = read(&path)?;
    accounts.lichess = lichess;
    publish_collection(&path, &accounts)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn an_incomplete_grant_is_damaged_and_a_failed_write_preserves_the_link() -> io::Result<()> {
        let directory =
            std::env::temp_dir().join(format!("zobrist-account-grant-{}", std::process::id()));
        fs::create_dir(&directory)?;
        let live = directory.join("accounts.json");
        fs::write(
            &live,
            br#"{"lichess":{"id":"rook","username":"Rook","token":""}}"#,
        )?;
        let damaged = read(&live).is_err();
        let original =
            br#"{"lichess":{"id":"rook","username":"Rook","token":"fixture-only-grant"}}"#;
        fs::write(&live, original)?;
        fs::create_dir(directory.join("accounts.tmp"))?;
        assert!(save(&directory, None).is_err());
        assert!(fs::read(&live)?.as_slice() == original);
        fs::remove_dir_all(directory)?;
        assert!(damaged);
        Ok(())
    }

    #[cfg(unix)]
    #[test]
    fn publishes_owner_only_even_after_a_legacy_file_and_leftover_staging_file() -> io::Result<()> {
        use std::os::unix::fs::PermissionsExt as _;
        let directory =
            std::env::temp_dir().join(format!("zobrist-account-mode-{}", std::process::id()));
        fs::create_dir(&directory)?;
        let live = directory.join("accounts.json");
        let staged = directory.join("accounts.tmp");
        fs::write(&live, br#"{"lichessUsername":"OldName"}"#)?;
        fs::set_permissions(&live, fs::Permissions::from_mode(0o644))?;
        fs::write(&staged, b"leftover")?;
        fs::set_permissions(&staged, fs::Permissions::from_mode(0o644))?;
        save(&directory, None)?;
        let mode = fs::metadata(&live)?.permissions().mode() & 0o777;
        let still_staged = staged.try_exists()?;
        fs::remove_dir_all(directory)?;
        assert_eq!(mode, 0o600);
        assert!(!still_staged);
        Ok(())
    }
}
