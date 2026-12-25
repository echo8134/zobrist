//! A signed list of what was deleted lately. Whoever makes the backups fetches it often, so that an
//! older copy of the accounts can be told what it has to forget.

use std::collections::VecDeque;
use std::fs;
use std::io::{self, ErrorKind, Write as _};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use axum::http::StatusCode;
use ed25519_dalek::{Signature, Signer as _, SigningKey, VerifyingKey};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use tempfile::NamedTempFile;

use crate::ApiError;

const LIST: &str = "deletions.jsonl";
/// Made by the server and left out of every backup, so that only this server can sign.
const KEY: &str = "deletions.key";
const FORMAT: u8 = 1;
/// No backup that somebody would put back is older.
const KEPT: u64 = 35 * 24 * 60 * 60;
const MOST: usize = 20_000;
/// Keeps one account from pushing out the entries of the others.
const MOST_OF_ONE: usize = 1_000;
pub(super) const TOO_MANY: ApiError = ApiError(
    StatusCode::TOO_MANY_REQUESTS,
    "This account deleted too often in the last weeks. Try again later.",
);

#[derive(Clone, Deserialize, Eq, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub(super) enum Deletion {
    Account,
    /// The training results of an account begin with this round afterwards.
    Training {
        round: u64,
    },
    Analysis {
        /// The ID in the address of the analysis, which names its folder too.
        #[serde(with = "hex::serde")]
        analysis: [u8; 16],
    },
    /// From a newer version. After a step back to this one, the list still has to keep it.
    #[serde(untagged)]
    Unknown(Map<String, Value>),
}

#[derive(Clone, Deserialize, Serialize)]
pub(super) struct Entry {
    number: u64,
    /// Seconds since 1970.
    time: u64,
    /// The SHA-256 of the ID, which names the folder of the account too.
    #[serde(with = "hex::serde")]
    pub(super) account: [u8; 32],
    #[serde(flatten)]
    pub(super) deletion: Deletion,
}

#[derive(Deserialize, Serialize)]
struct Header {
    format: u8,
    #[serde(with = "hex::serde")]
    key: [u8; 32],
    /// The number of the oldest entry, or `next` without any.
    first: u64,
    /// The number of the next entry. It never gets smaller.
    next: u64,
    /// When the server signed the list, in seconds since 1970.
    time: u64,
}

/// The last line. It signs all bytes before it.
#[derive(Deserialize, Serialize)]
struct Seal {
    #[serde(with = "hex::serde")]
    signature: [u8; 64],
}

#[derive(Clone)]
pub(super) struct List {
    next: u64,
    time: u64,
    entries: VecDeque<Entry>,
}

impl Default for List {
    fn default() -> Self {
        Self {
            next: 1,
            time: 0,
            entries: VecDeque::new(),
        }
    }
}

impl List {
    /// The list that belongs to these accounts. A copy from before the first list has none.
    pub(super) fn beside(accounts: &Path) -> io::Result<Self> {
        match fs::read_to_string(accounts.join(LIST)) {
            Ok(text) => Self::parse(&text),
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(Self::default()),
            Err(error) => Err(error),
        }
    }

    /// Checks the signature only against the key in the list itself. This finds damage, but not a
    /// list of somebody else.
    pub(super) fn parse(text: &str) -> io::Result<Self> {
        let invalid = |reason: &str| io::Error::new(ErrorKind::InvalidData, reason);
        let damaged = || invalid("The list of deletions is damaged.");
        let last = text
            .strip_suffix('\n')
            .and_then(|text| text.rfind('\n'))
            .ok_or_else(damaged)?;
        let (signed, seal) = text.split_at(last + 1);
        let mut lines = signed.lines();
        let header: Header = serde_json::from_str(lines.next().unwrap_or_default())?;
        if header.format != FORMAT {
            return Err(invalid(
                "Only a newer version of the server can read this list of deletions.",
            ));
        }
        let Seal { signature } = serde_json::from_str(seal)?;
        VerifyingKey::from_bytes(&header.key)
            .and_then(|key| key.verify_strict(signed.as_bytes(), &Signature::from(signature)))
            .map_err(|_| damaged())?;
        let entries = lines
            .map(serde_json::from_str)
            .collect::<Result<VecDeque<Entry>, _>>()?;
        if !(header.first..header.next).eq(entries.iter().map(|entry| entry.number)) {
            return Err(damaged());
        }
        Ok(Self {
            next: header.next,
            time: header.time,
            entries,
        })
    }

    pub(super) fn first(&self) -> u64 {
        self.entries.front().map_or(self.next, |entry| entry.number)
    }

    pub(super) fn next(&self) -> u64 {
        self.next
    }

    pub(super) fn since(&self, number: u64) -> impl Iterator<Item = &Entry> {
        self.entries
            .iter()
            .filter(move |entry| entry.number >= number)
    }

    fn signed(&self, key: &SigningKey) -> serde_json::Result<String> {
        let header = Header {
            format: FORMAT,
            key: key.verifying_key().to_bytes(),
            first: self.first(),
            next: self.next,
            time: self.time,
        };
        let mut text = serde_json::to_string(&header)? + "\n";
        for entry in &self.entries {
            text.push_str(&serde_json::to_string(entry)?);
            text.push('\n');
        }
        let signature = key.sign(text.as_bytes()).to_bytes();
        text.push_str(&serde_json::to_string(&Seal { signature })?);
        text.push('\n');
        Ok(text)
    }
}

pub(super) enum Failure {
    /// The account has as many entries as one account may have.
    TooMany,
    Storage,
}

impl From<io::Error> for Failure {
    fn from(_: io::Error) -> Self {
        Self::Storage
    }
}

#[derive(Clone)]
pub(super) struct Deletions(Arc<Shared>);

struct Shared {
    folder: PathBuf,
    key: SigningKey,
    list: Mutex<List>,
}

impl Deletions {
    /// Leaves the list as it is until something is added or `keep_signed` is called.
    pub(super) fn open(folder: PathBuf) -> io::Result<Self> {
        fs::create_dir_all(&folder)?;
        Ok(Self(Arc::new(Shared {
            key: key(&folder)?,
            list: Mutex::new(List::beside(&folder)?),
            folder,
        })))
    }

    /// Signs the list now and every hour, so that everybody sees that nothing is missing in it.
    pub(super) fn keep_signed(&self) -> io::Result<()> {
        self.sign()?;
        let shared = Arc::downgrade(&self.0);
        // After an error the next hour tries again.
        thread::spawn(move || {
            loop {
                thread::sleep(Duration::from_hours(1));
                let Some(shared) = shared.upgrade() else {
                    break;
                };
                Self(shared).sign().unwrap_or_default();
            }
        });
        Ok(())
    }

    /// Call this before the deletion itself. Then a stop in between can leave an entry without its
    /// deletion, but never a deletion without its entry.
    pub(super) fn add(&self, account: &str, deletion: Deletion) -> Result<(), Failure> {
        let account = Sha256::digest(account).into();
        self.change(|list| {
            let own = list.entries.iter().filter(|entry| entry.account == account);
            // An account must always be able to go as a whole.
            if deletion != Deletion::Account && own.count() >= MOST_OF_ONE {
                return Err(Failure::TooMany);
            }
            if list.entries.len() >= MOST {
                list.entries.pop_front();
            }
            list.entries.push_back(Entry {
                number: list.next,
                time: list.time,
                account,
                deletion,
            });
            list.next += 1;
            Ok(())
        })
    }

    fn sign(&self) -> io::Result<()> {
        self.change(|_| Ok(()))
    }

    /// Returns once the changed list is on the disk.
    fn change<E: From<io::Error>>(
        &self,
        change: impl FnOnce(&mut List) -> Result<(), E>,
    ) -> Result<(), E> {
        let mut current = self.0.list.lock().unwrap_or_else(PoisonError::into_inner);
        let mut list = current.clone();
        // Whoever fetches the lists takes one with an earlier time for an old one.
        list.time = list.time.max(now()?);
        while let Some(oldest) = list.entries.front()
            && list.time.saturating_sub(oldest.time) > KEPT
        {
            list.entries.pop_front();
        }
        change(&mut list)?;
        let text = list.signed(&self.0.key).map_err(io::Error::from)?;
        staged(&self.0.folder, &text)?
            .persist(self.0.folder.join(LIST))
            .map_err(io::Error::from)?;
        // Somebody can have read the new list already, so its numbers are taken from here on.
        *current = list;
        Ok(settle(&self.0.folder)?)
    }
}

/// Puts this text in the place of the list beside these accounts.
pub(super) fn replace(accounts: &Path, text: &str) -> io::Result<()> {
    staged(accounts, text)?.persist(accounts.join(LIST))?;
    settle(accounts)
}

fn now() -> io::Result<u64> {
    let time = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(io::Error::other)?;
    Ok(time.as_secs())
}

fn key(folder: &Path) -> io::Result<SigningKey> {
    let path = folder.join(KEY);
    let mut secret = [0; 32];
    match fs::read_to_string(&path) {
        Ok(text) => hex::decode_to_slice(text.trim_end(), &mut secret).map_err(|_| {
            io::Error::new(
                ErrorKind::InvalidData,
                "The key for the list of deletions is damaged.",
            )
        })?,
        Err(error) if error.kind() == ErrorKind::NotFound => {
            getrandom::fill(&mut secret).map_err(|error| io::Error::other(error.to_string()))?;
            staged(folder, &(hex::encode(secret) + "\n"))?.persist_noclobber(path)?;
            settle(folder)?;
        }
        Err(error) => return Err(error),
    }
    Ok(SigningKey::from_bytes(&secret))
}

/// A new file that only this server can read.
fn staged(folder: &Path, text: &str) -> io::Result<NamedTempFile> {
    let mut staged = NamedTempFile::new_in(folder)?;
    staged.write_all(text.as_bytes())?;
    staged.as_file().sync_all()?;
    Ok(staged)
}

/// Otherwise a power cut can undo which files the folder has.
pub(super) fn settle(folder: &Path) -> io::Result<()> {
    #[cfg(unix)]
    fs::File::open(folder)?.sync_all()?;
    #[cfg(not(unix))]
    let _ = folder;
    Ok(())
}
