//! How long each account may use the engine in a month, and how long all of them together.

use std::collections::BTreeMap;
use std::fs;
use std::io::{self, ErrorKind};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use serde::{Deserialize, Serialize};
use tempfile::NamedTempFile;
use time::OffsetDateTime;
use tokio::sync::OwnedSemaphorePermit;
use tokio::task::{JoinHandle, spawn_blocking};
use tokio::time::{Duration, Instant, sleep_until, timeout, timeout_at};
use zobrist_engine::remote::Reason;

use crate::storage::Storage;

/// Lies beside the folders of the accounts. An older version of the server leaves it alone.
const FILE: &str = "engine.json";
const VERSION: u8 = 1;
/// How much time is written down as used before it is used.
const PIECE: u64 = 60;
/// How long the disk may take to write that down. The next piece is due this long before its use.
pub(super) const WRITING: Duration = Duration::from_secs(10);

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
    /// Begins a new month. A clock that goes back gives no used time back. An account that left
    /// the configuration keeps its entry until then, so that it cannot come back for its hours.
    fn turn(&mut self, month: Month, storage: &Storage) {
        if month > self.month {
            self.month = month;
            self.used_seconds = 0;
            self.accounts.retain(|id, _| storage.account(id).is_some());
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
    storage: Storage,
    /// Held while the file changes. Whoever only reads the book never waits for the disk.
    file: Mutex<()>,
    /// Nothing if the file cannot be read. Then nobody has the engine, and the file stays as it
    /// is for whoever repairs it.
    book: Mutex<Option<Book>>,
}

impl Hours {
    pub(super) fn open(storage: Storage) -> Self {
        let path = storage.shared_file(FILE);
        let book = match fs::read(&path) {
            Ok(bytes) => serde_json::from_slice(&bytes)
                .ok()
                .filter(|stored: &Stored| stored.version == VERSION)
                .map(|stored| stored.book),
            // Nobody has the engine until an administrator says so.
            Err(error) if error.kind() == ErrorKind::NotFound => Some(Book {
                month: Month::now(),
                ..Book::default()
            }),
            Err(_) => None,
        };
        let last_month = book.as_ref().is_some_and(|book| book.month < Month::now());
        let hours = Self(Arc::new(Shared {
            path,
            storage,
            file: Mutex::default(),
            book: Mutex::new(book),
        }));
        if last_month {
            // Forgets deleted accounts. If that fails, the next analysis does it.
            hours.change(|_| Ok(())).ok();
        }
        hours
    }

    fn stored(&self) -> MutexGuard<'_, Option<Book>> {
        // Every change is one assignment, so a panic elsewhere leaves nothing half done.
        self.0.book.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The book as it stands, unless its file is damaged.
    pub(super) fn book(&self) -> Option<Book> {
        let mut book = self.stored().clone()?;
        book.turn(Month::now(), &self.0.storage);
        Some(book)
    }

    /// Changes the book on disk first, so that a failure leaves the old state in use.
    fn change<T>(&self, change: impl FnOnce(&mut Book) -> Result<T, Reason>) -> Result<T, Reason> {
        let _file = self.0.file.lock().unwrap_or_else(PoisonError::into_inner);
        let mut book = self.stored().clone().ok_or(Reason::Unavailable)?;
        book.turn(Month::now(), &self.0.storage);
        let answer = change(&mut book)?;
        self.write(&book).map_err(|_| Reason::Unavailable)?;
        *self.stored() = Some(book);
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

    /// Whoever signs in again after a deletion has no hours until an administrator gives some.
    pub(super) fn forget(&self, account: &str) -> Result<(), Reason> {
        if !self
            .book()
            .ok_or(Reason::Unavailable)?
            .accounts
            .contains_key(account)
        {
            return Ok(());
        }
        self.change(|book| {
            book.accounts.remove(account);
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

    /// Replaces the time that was taken for an analysis by the time that it used.
    fn settle(&self, account: &str, taken: u64, used: u64) -> Result<(), Reason> {
        self.change(|book| {
            let account = book.accounts.get_mut(account).ok_or(Reason::Hours)?;
            // A new month has forgotten what was taken before it.
            let rest = taken.saturating_sub(used).min(account.used_seconds);
            let more = used.saturating_sub(taken);
            account.used_seconds = account.used_seconds - rest + more;
            book.used_seconds = book.used_seconds.saturating_sub(rest) + more;
            Ok(())
        })
    }
}

/// The time of one analysis. It is written down as used before it is used, so a crash of the
/// server never leaves used time out.
pub(super) struct Meter {
    hours: Hours,
    account: String,
    start: Instant,
    taken: u64,
    /// The next piece, while it is being written down.
    next: Option<JoinHandle<Result<u64, Reason>>>,
    /// Kept until the time is settled, so that the next analysis knows what is left.
    _place: OwnedSemaphorePermit,
}

impl Meter {
    /// Begins with the first piece, or tells why there is none.
    pub(super) async fn start(
        hours: Hours,
        account: String,
        place: OwnedSemaphorePermit,
    ) -> Result<Self, Reason> {
        let mut meter = Self {
            hours,
            account,
            start: Instant::now(),
            taken: 0,
            next: None,
            _place: place,
        };
        let first = timeout(WRITING, meter.extend()).await;
        meter.start = Instant::now();
        match first {
            Ok(Ok(())) => Ok(meter),
            Ok(Err(reason)) => Err(reason),
            Err(_) => {
                meter.stop();
                Err(Reason::Unavailable)
            }
        }
    }

    /// The seconds that the account has for this analysis, if nothing else ends it before.
    pub(super) fn seconds(&self) -> u64 {
        let left = self.hours.left(&self.account).unwrap_or(0);
        self.taken.saturating_add(left)
    }

    /// When the time that was taken so far is over.
    fn end(&self) -> Instant {
        self.start + Duration::from_secs(self.taken)
    }

    /// Takes one piece after the other until there is none, and tells why when the time is over.
    pub(super) async fn run(&mut self) -> Reason {
        loop {
            let end = self.end();
            sleep_until(end - WRITING).await;
            match timeout_at(end, self.extend()).await {
                Ok(Ok(())) => {}
                Ok(Err(reason)) => {
                    sleep_until(end).await;
                    return reason;
                }
                Err(_) => return Reason::Unavailable,
            }
        }
    }

    /// Takes the next piece. Whoever stops waiting for it can wait again later.
    async fn extend(&mut self) -> Result<(), Reason> {
        let next = self.next.get_or_insert_with(|| {
            let (hours, account) = (self.hours.clone(), self.account.clone());
            spawn_blocking(move || hours.take(&account))
        });
        let taken = next.await;
        self.next = None;
        self.taken += taken.map_err(|_| Reason::Unavailable)??;
        Ok(())
    }

    /// Settles the time, without holding up the player for it. A second that has begun counts.
    pub(super) fn stop(mut self) {
        let time = self.start.elapsed();
        tokio::spawn(async move {
            if self.next.is_some() {
                self.extend().await.ok();
            }
            let begun = u64::try_from(time.as_millis().div_ceil(1000)).unwrap_or(u64::MAX);
            // The analysis ends a moment after its time is over, and that moment is free.
            let used = time.as_secs().max(begun.min(self.taken));
            if used != self.taken {
                // If this fails, the account loses little more than a minute.
                let settle = move || self.hours.settle(&self.account, self.taken, used);
                drop(spawn_blocking(settle).await);
            }
        });
    }
}
