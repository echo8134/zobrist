//! How long each account may use the engine in a month, and how long all of them together.

use std::collections::BTreeMap;
use std::fs;
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use serde::{Deserialize, Serialize};
use tempfile::NamedTempFile;
use time::OffsetDateTime;
use tokio::task::spawn_blocking;
use tokio::time::{Duration, Instant};
use zobrist_engine::remote::Reason;

/// Lies beside the folders of the accounts. An older version of the server leaves it alone.
const FILE: &str = "engine.json";
const VERSION: u8 = 1;
/// How much time is written down as used before it is used.
const PIECE: u64 = 60;

#[derive(Deserialize, Serialize)]
struct Stored {
    version: u8,
    #[serde(flatten)]
    book: Book,
}

/// What an administrator allowed, and what was used of it.
#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Book {
    /// What all accounts together may use in a month.
    shared_seconds: u64,
    /// What they used. An account that is deleted gives nothing of it back.
    used_seconds: u64,
    month: Month,
    accounts: BTreeMap<String, Allowance>,
}

#[derive(Clone, Copy, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Allowance {
    /// What the account may use in a month. Without any it does not have the engine.
    seconds: u64,
    used_seconds: u64,
}

/// The month that the used time belongs to, such as `2026-12`.
#[derive(Clone, Copy, Default, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(into = "String", try_from = "String")]
struct Month {
    year: u16,
    month: u8,
}

impl Month {
    fn now() -> Self {
        let now = OffsetDateTime::now_utc();
        Self {
            year: u16::try_from(now.year()).unwrap_or_default(),
            month: now.month().into(),
        }
    }
}

impl From<Month> for String {
    fn from(Month { year, month }: Month) -> Self {
        format!("{year:04}-{month:02}")
    }
}

impl TryFrom<String> for Month {
    type Error = &'static str;

    fn try_from(text: String) -> Result<Self, Self::Error> {
        text.split_once('-')
            .and_then(|(year, month)| {
                let year = year.parse().ok()?;
                let month = month.parse().ok()?;
                Some(Self { year, month })
            })
            .filter(|month| (1..=12).contains(&month.month) && String::from(*month) == text)
            .ok_or("Expected a month such as 2026-12.")
    }
}

impl Book {
    /// Begins a new month. A clock that goes back gives no used time back.
    fn turn(&mut self, month: Month) {
        if month > self.month {
            self.month = month;
            self.used_seconds = 0;
            for account in self.accounts.values_mut() {
                account.used_seconds = 0;
            }
        }
        self.accounts
            .retain(|_, account| account.seconds > 0 || account.used_seconds > 0);
    }

    fn left(&self, account: &str) -> Result<u64, Reason> {
        let own = self.accounts.get(account).copied().unwrap_or_default();
        let own = own.seconds.saturating_sub(own.used_seconds);
        let shared = self.shared_seconds.saturating_sub(self.used_seconds);
        match (own, shared) {
            (0, _) => Err(Reason::Hours),
            (_, 0) => Err(Reason::SharedHours),
            _ => Ok(own.min(shared)),
        }
    }
}

#[derive(Clone)]
pub(super) struct Hours(Arc<Shared>);

struct Shared {
    path: PathBuf,
    /// Nothing if the file cannot be read. Then nobody has the engine, and the file stays as it
    /// is for whoever repairs it.
    book: Mutex<Option<Book>>,
}

impl Hours {
    pub(super) fn open(folder: &Path) -> Self {
        let path = folder.join(FILE);
        let book = match fs::read(&path) {
            Ok(bytes) => serde_json::from_slice(&bytes)
                .ok()
                .filter(|stored: &Stored| stored.version == VERSION)
                .map(|stored| stored.book),
            // Nobody has the engine until an administrator says so.
            Err(error) if error.kind() == ErrorKind::NotFound => Some(Book::default()),
            Err(_) => None,
        };
        Self(Arc::new(Shared {
            path,
            book: Mutex::new(book),
        }))
    }

    fn lock(&self) -> MutexGuard<'_, Option<Book>> {
        // Every change is one assignment, so a panic elsewhere leaves nothing half done.
        self.0.book.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The book as it stands, unless its file is damaged.
    pub(super) fn book(&self) -> Option<Book> {
        let mut book = self.lock().clone()?;
        book.turn(Month::now());
        Some(book)
    }

    /// Changes the book on disk first, so that a failure leaves the old state in use.
    fn change<T>(&self, change: impl FnOnce(&mut Book) -> Result<T, Reason>) -> Result<T, Reason> {
        let mut current = self.lock();
        let mut book = current.clone().ok_or(Reason::Unavailable)?;
        book.turn(Month::now());
        let answer = change(&mut book)?;
        self.write(&book).map_err(|_| Reason::Unavailable)?;
        *current = Some(book);
        Ok(answer)
    }

    fn write(&self, book: &Book) -> io::Result<()> {
        let folder = self.0.path.parent().ok_or(ErrorKind::InvalidInput)?;
        fs::create_dir_all(folder)?;
        let mut staged = NamedTempFile::new_in(folder)?;
        let stored = Stored {
            version: VERSION,
            book: book.clone(),
        };
        serde_json::to_writer(&mut staged, &stored)?;
        staged.as_file().sync_all()?;
        staged.persist(&self.0.path)?;
        // Otherwise the old file can come back after a power cut, and with it used time.
        #[cfg(unix)]
        fs::File::open(folder)?.sync_all()?;
        Ok(())
    }

    pub(super) fn share(&self, seconds: u64) -> Result<(), Reason> {
        self.change(|book| {
            book.shared_seconds = seconds;
            Ok(())
        })
    }

    pub(super) fn allow(&self, account: String, seconds: u64) -> Result<(), Reason> {
        self.change(|book| {
            book.accounts.entry(account).or_default().seconds = seconds;
            Ok(())
        })
    }

    /// The seconds that an account has left, if it has the engine at all.
    pub(super) fn left(&self, account: &str) -> Option<u64> {
        let book = self.book()?;
        let has_engine = book.accounts.get(account)?.seconds > 0;
        has_engine.then(|| book.left(account).unwrap_or(0))
    }

    /// Writes down the next minute as used, or less if there is not that much left.
    fn take(&self, account: &str) -> Result<u64, Reason> {
        self.change(|book| {
            let seconds = book.left(account)?.min(PIECE);
            let account = book.accounts.get_mut(account).ok_or(Reason::Hours)?;
            account.used_seconds += seconds;
            book.used_seconds += seconds;
            Ok(seconds)
        })
    }

    fn give_back(&self, account: &str, seconds: u64) -> Result<(), Reason> {
        self.change(|book| {
            let account = book.accounts.get_mut(account).ok_or(Reason::Hours)?;
            // A new month has forgotten what was taken before it.
            let seconds = seconds.min(account.used_seconds);
            account.used_seconds -= seconds;
            book.used_seconds = book.used_seconds.saturating_sub(seconds);
            Ok(())
        })
    }
}

/// The time of one analysis. It is written down as used a minute ahead, so a crash of the server
/// never leaves used time out.
pub(super) struct Meter {
    hours: Hours,
    account: String,
    start: Instant,
    taken: u64,
}

impl Meter {
    pub(super) async fn start(hours: Hours, account: String) -> Result<Self, Reason> {
        let mut meter = Self {
            hours,
            account,
            start: Instant::now(),
            taken: 0,
        };
        meter.extend().await?;
        Ok(meter)
    }

    /// When the time that was taken so far is over.
    pub(super) fn end(&self) -> Instant {
        self.start + Duration::from_secs(self.taken)
    }

    /// Whether the account still has the engine.
    pub(super) fn allowed(&self) -> bool {
        self.hours.left(&self.account).is_some()
    }

    pub(super) async fn extend(&mut self) -> Result<(), Reason> {
        let (hours, account) = (self.hours.clone(), self.account.clone());
        self.taken += spawn_blocking(move || hours.take(&account))
            .await
            .map_err(|_| Reason::Unavailable)??;
        Ok(())
    }

    /// Gives back what was taken and not used. A second that has begun counts.
    pub(super) async fn stop(self) {
        let used = self.start.elapsed().as_millis().div_ceil(1000);
        let rest = self
            .taken
            .saturating_sub(u64::try_from(used).unwrap_or(u64::MAX));
        if rest > 0 {
            // If this fails, the account loses less than a minute.
            drop(spawn_blocking(move || self.hours.give_back(&self.account, rest)).await);
        }
    }
}
