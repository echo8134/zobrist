//! Who is signed in through `WorkOS`. The sessions of an account lie in its folder, so that a
//! restart ends none of them.

use std::collections::HashMap;
use std::fs;
use std::io::{self, ErrorKind};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::storage::Storage;

pub(super) const FILE: &str = "sessions.json";

const LIFETIME: Duration = Duration::from_hours(30 * 24);
const ADMINISTRATOR_LIFETIME: Duration = Duration::from_hours(24);
const ACCOUNT_LIMIT: usize = 10;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Stored {
    client_id: String,
    /// From the oldest to the newest.
    sessions: Vec<Session>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Session {
    /// A copy of the file must not sign anyone in, so the token itself is never stored.
    token_sha256: String,
    /// The ID that `WorkOS` gave the session, for signing out there.
    provider_id: String,
    /// Milliseconds since 1970, different for each session of an account.
    started: u64,
}

pub(super) struct Sessions {
    client_id: String,
    storage: Storage,
    /// Held through every change, so that `open` is free while the disk works and every other
    /// request goes on.
    writing: Mutex<()>,
    open: Mutex<HashMap<String, Open>>,
}

struct Open {
    account: String,
    session: Session,
}

/// What a token stands for.
pub(super) struct Holder {
    pub(super) account: String,
    pub(super) provider_id: String,
    /// Seconds since 1970.
    pub(super) expires: u64,
}

impl Sessions {
    pub(super) fn open(client_id: String, storage: Storage) -> io::Result<Self> {
        let sessions = Self {
            client_id,
            storage,
            writing: Mutex::default(),
            open: Mutex::default(),
        };
        let mut open = sessions.lock();
        for account in sessions.storage.ids() {
            let path = sessions.storage.folder(&account).join(FILE);
            let stored = match fs::read(path) {
                Ok(bytes) => serde_json::from_slice::<Stored>(&bytes),
                Err(error) if error.kind() == ErrorKind::NotFound => continue,
                Err(error) => return Err(error),
            };
            // Without a readable file its account signs in again, which loses nothing. Sessions
            // of another application of WorkOS end the same way.
            let Some(stored) = stored
                .ok()
                .filter(|stored| stored.client_id == sessions.client_id)
            else {
                continue;
            };
            for session in stored.sessions {
                let account = account.clone();
                open.insert(session.token_sha256.clone(), Open { account, session });
            }
        }
        drop(open);
        Ok(sessions)
    }

    fn writing(&self) -> MutexGuard<'_, ()> {
        self.writing.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn lock(&self) -> MutexGuard<'_, HashMap<String, Open>> {
        // Every change is one insertion or removal, so a panic elsewhere leaves nothing half done.
        self.open.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// An administrator can be named after a session started, so its end is never stored.
    fn expires(&self, open: &Open) -> u64 {
        let lifetime = if self.storage.is_administrator(&open.account) {
            ADMINISTRATOR_LIFETIME
        } else {
            LIFETIME
        };
        open.session.started / 1000 + lifetime.as_secs()
    }

    pub(super) fn find(&self, token: &str) -> Option<Holder> {
        let sessions = self.lock();
        let open = sessions.get(&hash(token))?;
        let expires = self.expires(open);
        (expires > now().as_secs()).then(|| Holder {
            account: open.account.clone(),
            provider_id: open.session.provider_id.clone(),
            expires,
        })
    }

    /// Starts a session and returns its token. An account with too many loses its oldest one.
    pub(super) fn start(&self, account: &str, provider_id: String) -> io::Result<String> {
        let mut bytes = [0; 32];
        getrandom::fill(&mut bytes).map_err(io::Error::other)?;
        let token = URL_SAFE_NO_PAD.encode(bytes);
        let now = now();
        let _writing = self.writing();
        let mut own = {
            let mut sessions = self.lock();
            sessions.retain(|_, open| self.expires(open) > now.as_secs());
            own(&sessions, account)
        };
        let newest = own.last().map_or(0, |session| session.started + 1);
        own.push(Session {
            token_sha256: hash(&token),
            provider_id,
            started: newest.max(u64::try_from(now.as_millis()).map_err(io::Error::other)?),
        });
        let kept = own.split_off(own.len().saturating_sub(ACCOUNT_LIMIT));
        self.store(account, kept.clone())?;
        let mut sessions = self.lock();
        for session in own {
            sessions.remove(&session.token_sha256);
        }
        for session in kept {
            let account = account.to_owned();
            sessions.insert(session.token_sha256.clone(), Open { account, session });
        }
        Ok(token)
    }

    /// A session that cannot be removed from the file goes on, because a restart would bring it
    /// back after its owner believed that it had ended.
    pub(super) fn end(&self, token: &str) -> io::Result<()> {
        let token_sha256 = hash(token);
        let _writing = self.writing();
        let (account, mut kept) = {
            let sessions = self.lock();
            let Some(open) = sessions.get(&token_sha256) else {
                return Ok(());
            };
            (open.account.clone(), own(&sessions, &open.account))
        };
        kept.retain(|session| session.token_sha256 != token_sha256);
        self.store(&account, kept)?;
        self.lock().remove(&token_sha256);
        Ok(())
    }

    fn store(&self, account: &str, sessions: Vec<Session>) -> io::Result<()> {
        self.storage.write(
            account,
            FILE,
            &Stored {
                client_id: self.client_id.clone(),
                sessions,
            },
        )
    }
}

fn own(sessions: &HashMap<String, Open>, account: &str) -> Vec<Session> {
    let mut own: Vec<_> = sessions
        .values()
        .filter(|open| open.account == account)
        .map(|open| open.session.clone())
        .collect();
    own.sort_unstable_by_key(|session| session.started);
    own
}

fn hash(token: &str) -> String {
    hex::encode(Sha256::digest(token))
}

pub(super) fn now() -> Duration {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
}
