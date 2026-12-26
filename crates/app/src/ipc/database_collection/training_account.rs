//! The training results in the player's Zobrist account, which are the same on every device.
//!
//! The results stay in their files on this computer, and training never waits for the server. The
//! server keeps a list of entries that it does not read. This module sends what the list lacks and
//! takes over what other devices added.

use std::cell::Cell;
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::{self, ErrorKind};
use std::path::Path;

use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest as _, Sha256};
use ts_rs::TS;
use zobrist_board::{PuzzleTry, TrainingEntry};
use zobrist_core::rules::WrittenPosition;

use super::puzzles::PuzzleResults;
use super::training::{Progress, Recall, now};
use crate::ipc::Response;
use crate::ipc::cloud::{CloudAccess, CloudRefusal};
use crate::ipc::file_collection::{lock_collection, publish_collection, read_list};
use crate::ipc::workos::ZobristAccount;

const FILE: &str = "training-account.json";
const LOCK: &str = "training-account.lock";
/// The results of accounts that are not the current one, in a folder for each.
const OTHERS: &str = "training-accounts";
/// Goes up when `Saved` learns something new. The app then reads the whole list again.
const READS: u32 = 1;
/// Below the 2 MB that the server takes at once.
const REQUEST_BYTES: usize = 1024 * 1024;
/// About 2 MB and one entry of 256 KB.
const ANSWER_LIMIT: u64 = 4 * 1024 * 1024;
/// More than an account can hold. It ends a sync with a server that never comes to an end.
const EXCHANGES: usize = 500;

/// One result as the account keeps it. Its body also stays in the account when the app changes, so
/// a field that means something else needs a new version.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub(super) struct Entry {
    id: String,
    body: Saved,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(untagged)]
pub(super) enum Saved {
    /// Also the website writes and reads these.
    Shared(TrainingEntry),
    /// Only this app has them.
    Opening {
        version: u32,
        #[serde(flatten)]
        opening: Opening,
    },
}

/// All times are in seconds since 1970, and all positions are EPD.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(tag = "type")]
pub(super) enum Opening {
    /// One answer in the opening training.
    #[serde(rename = "opening")]
    Answer {
        position: String,
        at: u64,
        right: bool,
    },
    /// What a device knew before it kept each answer.
    #[serde(rename = "openingStart")]
    Start {
        at: u64,
        positions: BTreeMap<String, Recall>,
    },
}

impl From<PuzzleTry> for Saved {
    fn from(one: PuzzleTry) -> Self {
        Self::Shared(TrainingEntry::Puzzle(one))
    }
}

impl From<Opening> for Saved {
    fn from(opening: Opening) -> Self {
        Self::Opening {
            version: 1,
            opening,
        }
    }
}

impl Entry {
    pub(super) fn new(id: &str, saved: impl Into<Saved>) -> Self {
        Self {
            id: id.to_owned(),
            body: saved.into(),
        }
    }
}

impl Received {
    /// Nothing for an entry of a newer app, which stays in the account.
    fn read(self) -> Option<Entry> {
        let body = serde_json::from_value(self.body).ok()?;
        let position = |text: &String| text.parse::<WrittenPosition>().is_ok();
        let readable = match &body {
            Saved::Shared(TrainingEntry::Puzzle(one)) => position(&one.position),
            Saved::Opening { version, opening } => {
                *version == 1
                    && match opening {
                        Opening::Answer { position: text, .. } => position(text),
                        Opening::Start { positions, .. } => positions.keys().all(position),
                    }
            }
        };
        readable.then_some(Entry { id: self.id, body })
    }
}

/// One of the files with training results.
pub(super) trait Results: Default + Serialize {
    const FILE: &str;
    const LOCK: &str;

    fn read(directory: &Path) -> io::Result<Self>;
    /// Gives an ID to results of older versions that have none, and tells whether there were any.
    fn name(&mut self, now: u64) -> io::Result<bool>;
    fn list(&self) -> Vec<Entry>;
    /// Takes over an entry of this kind, and tells whether it was new.
    fn take(&mut self, id: &str, saved: &Saved, now: u64) -> io::Result<bool>;
}

fn list<R: Results>(directory: &Path, now: u64) -> io::Result<Vec<Entry>> {
    let _lock = lock_collection(directory, R::LOCK)?;
    let mut results = R::read(directory)?;
    if results.name(now)? {
        publish_collection(&directory.join(R::FILE), &results)?;
    }
    Ok(results.list())
}

fn take<R: Results>(directory: &Path, entries: &[Entry], now: u64) -> io::Result<bool> {
    let _lock = lock_collection(directory, R::LOCK)?;
    let mut results = R::read(directory)?;
    let mut changed = false;
    for Entry { id, body } in entries {
        changed |= results.take(id, body, now)?;
    }
    if changed {
        publish_collection(&directory.join(R::FILE), &results)?;
    }
    Ok(changed)
}

/// Moves the results of one folder into another one. After a crash it can run again.
fn carry<R: Results>(from: &Path, to: &Path, now: u64) -> io::Result<bool> {
    let _lock = lock_collection(from, R::LOCK)?;
    let mut results = R::read(from)?;
    // The IDs are saved first, so that a second run after a crash brings nothing twice.
    if results.name(now)? {
        publish_collection(&from.join(R::FILE), &results)?;
    }
    let changed = take::<R>(to, &results.list(), now)?;
    remove(&from.join(R::FILE))?;
    Ok(changed)
}

fn forget<R: Results>(directory: &Path) -> io::Result<bool> {
    let _lock = lock_collection(directory, R::LOCK)?;
    let path = directory.join(R::FILE);
    let known = path.try_exists()?;
    remove(&path)?;
    Ok(known)
}

fn remove(path: &Path) -> io::Result<()> {
    match fs::remove_file(path) {
        Err(error) if error.kind() != ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}

/// Whose results the app shows, and what each account already has.
#[derive(Default, Deserialize, Serialize)]
struct Accounts {
    /// Nobody before the first sign-in. After signing out it stays the last account.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    current: Option<String>,
    accounts: BTreeMap<String, Known>,
}

#[derive(Default, Deserialize, Serialize)]
struct Known {
    /// What the server said last. Only the server knows what it means.
    marker: Option<String>,
    /// What the app could read when it went through the list.
    reads: u32,
    /// The IDs that are in the account.
    saved: BTreeSet<String>,
}

fn read_accounts(directory: &Path) -> io::Result<Accounts> {
    read_list(
        &directory.join(FILE),
        "which training results your account has",
        "Your results are untouched. Restore the file from a backup, or move it aside to start again.",
        |bytes| Ok(serde_json::from_slice(bytes)?),
    )
}

#[derive(Serialize)]
struct News<'a> {
    marker: Option<&'a str>,
    entries: &'a [Entry],
}

#[derive(Deserialize)]
struct Answer {
    saving: bool,
    restart: Option<Restart>,
    entries: Vec<Received>,
    marker: String,
    more: bool,
    refused: Vec<Refused>,
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Restart {
    /// The app keeps what it has and sends what the list lacks.
    Merge,
    /// Everything was deleted, so the app drops what it has.
    Forget,
}

#[derive(Deserialize)]
struct Received {
    id: String,
    body: Value,
}

#[derive(Deserialize)]
struct Refused {
    id: String,
}

/// Makes the results of one account the ones that the app shows. Those that nobody owns yet go to
/// the first account.
fn hand_over(
    directory: &Path,
    accounts: &mut Accounts,
    account: &str,
    now: u64,
) -> io::Result<bool> {
    let folder = |name: &str| directory.join(OTHERS).join(name);
    let mut changed = false;
    if let Some(earlier) = accounts.current.as_deref()
        && earlier != account
    {
        changed |= carry::<PuzzleResults>(directory, &folder(earlier), now)?;
        changed |= carry::<Progress>(directory, &folder(earlier), now)?;
    }
    if accounts.current.as_deref() != Some(account) {
        accounts.current = Some(account.to_owned());
        publish_collection(&directory.join(FILE), &accounts)?;
    }
    // Also after a crash in the middle of an earlier change.
    let own = folder(account);
    if own.try_exists()? {
        changed |= carry::<PuzzleResults>(&own, directory, now)?;
        changed |= carry::<Progress>(&own, directory, now)?;
    }
    Ok(changed)
}

/// Sends and gets results until both sides have the same, and tells whether this computer got or
/// lost any. `exchange` gives nothing when the server does not answer now.
fn sync(
    directory: &Path,
    account: &str,
    now: u64,
    mut exchange: impl FnMut(&News<'_>) -> Option<Answer>,
) -> io::Result<bool> {
    let _lock = lock_collection(directory, LOCK)?;
    let mut accounts = read_accounts(directory)?;
    let mut changed = hand_over(directory, &mut accounts, account, now)?;
    let known = accounts.accounts.entry(account.to_owned()).or_default();
    if known.reads < READS {
        known.marker = None;
    }
    let mut refused = BTreeSet::new();
    let mut list_open = known.marker.is_none();
    for round in 0..EXCHANGES {
        let known = accounts.accounts.entry(account.to_owned()).or_default();
        let mut unsent = Vec::new();
        if !list_open {
            unsent.extend(list::<PuzzleResults>(directory, now)?);
            unsent.extend(list::<Progress>(directory, now)?);
            unsent.retain(|entry| !known.saved.contains(&entry.id) && !refused.contains(&entry.id));
            let mut bytes = 0;
            let mut fitting = 0;
            for entry in &unsent {
                bytes += serde_json::to_vec(entry)?.len();
                if bytes > REQUEST_BYTES {
                    break;
                }
                fitting += 1;
            }
            unsent.truncate(fitting);
            if unsent.is_empty() && round > 0 {
                break;
            }
        }
        let Some(answer) = exchange(&News {
            marker: known.marker.as_deref(),
            entries: &unsent,
        }) else {
            break;
        };
        match answer.restart {
            Some(restart) => {
                known.saved.clear();
                if restart == Restart::Forget {
                    changed |= forget::<PuzzleResults>(directory)?;
                    changed |= forget::<Progress>(directory)?;
                }
            }
            None if answer.saving => {
                refused.extend(answer.refused.into_iter().map(|refused| refused.id));
                let sent = unsent.into_iter().map(|entry| entry.id);
                known.saved.extend(sent.filter(|id| !refused.contains(id)));
            }
            None => {}
        }
        known
            .saved
            .extend(answer.entries.iter().map(|entry| entry.id.clone()));
        let entries: Vec<_> = answer
            .entries
            .into_iter()
            .filter_map(Received::read)
            .collect();
        // The results come before the marker. After a crash the server sends them again.
        changed |= take::<PuzzleResults>(directory, &entries, now)?;
        changed |= take::<Progress>(directory, &entries, now)?;
        known.marker = Some(answer.marker);
        known.reads = READS;
        list_open = answer.more;
        publish_collection(&directory.join(FILE), &accounts)?;
        if !answer.saving && !answer.more {
            break;
        }
    }
    Ok(changed)
}

/// What the player can do with the results in the account.
#[derive(Clone, Copy, Deserialize, TS)]
#[serde(tag = "type")]
pub enum TrainingAccountAction {
    /// Read how much the account keeps.
    State,
    /// Turn saving on or off for all devices.
    Save {
        /// Whether the account takes new results.
        saving: bool,
    },
    /// Delete the results in the account and on this computer. Other devices follow.
    DeleteAll,
}

/// The training results that an account keeps.
#[derive(Debug, PartialEq, Eq, Deserialize, Serialize, TS)]
pub struct TrainingAccount {
    /// Whether the account takes new results.
    saving: bool,
    /// The size of the results in the account.
    #[ts(type = "number")]
    bytes: u64,
}

/// Why results wait on this computer. They are sent again after a while.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, TS)]
pub enum TrainingDelay {
    /// The server was not reached.
    Offline,
    /// The server could not take the request now.
    Busy,
}

impl TrainingDelay {
    fn after(answer: Result<u16, CloudRefusal>) -> Option<Self> {
        match answer {
            Err(CloudRefusal::Offline) => Some(Self::Offline),
            Ok(408 | 429 | 500..=599) => Some(Self::Busy),
            _ => None,
        }
    }
}

const NOT_NOW: &str = "Your Zobrist account did not answer. Try again later.";

/// A signed-in player with an account that is open.
struct Session<'a> {
    account: &'a ZobristAccount,
    access: CloudAccess,
    /// Names the account in files and folders without telling its ID.
    name: String,
    delay: &'a Cell<Option<TrainingDelay>>,
}

impl<'a> Session<'a> {
    /// Nothing without a sign-in, a connection or an account that is open. `delay` learns whether
    /// a request can work later.
    fn open(account: &'a ZobristAccount, delay: &'a Cell<Option<TrainingDelay>>) -> Option<Self> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Me {
            id: String,
            /// When the session ends. A server can extend it with each visit.
            expires_at: Option<u64>,
        }
        let mut session = Self {
            account,
            access: account.cloud_access().ok()?,
            name: String::new(),
            delay,
        };
        let me: Me = session.send("GET", &["api", "me"], None::<()>)?;
        if let Some(expires) = me.expires_at {
            session.access.ends_at(account, expires);
        }
        let mut hash = Sha256::new();
        hash.update(session.access.server());
        hash.update([0]);
        hash.update(me.id);
        session.name = URL_SAFE_NO_PAD.encode(hash.finalize());
        Some(session)
    }

    /// Nothing when the server cannot answer now, or does not know the request yet.
    fn send<T: DeserializeOwned>(
        &self,
        method: &str,
        path: &[&str],
        body: Option<impl Serialize>,
    ) -> Option<T> {
        let body = body
            .map(|body| serde_json::to_vec(&body))
            .transpose()
            .ok()?;
        let answer = self.access.send(method, path, body, ANSWER_LIMIT);
        let status = answer.as_ref().map(|(status, _)| *status);
        self.delay
            .set(TrainingDelay::after(status.map_err(|refusal| *refusal)));
        let (status, answer) = answer.ok()?;
        if status == 401 {
            self.access.refused_by(self.account);
        }
        (status == 200)
            .then(|| serde_json::from_slice(&answer).ok())
            .flatten()
    }
}

/// Brings the results of this computer and of the account together, if the player is signed in.
pub(in crate::ipc) fn synchronize(
    directory: &Path,
    account: &ZobristAccount,
) -> io::Result<Response> {
    let delay = Cell::new(None);
    let changed = match Session::open(account, &delay) {
        Some(session) => sync(directory, &session.name, now()?, |news| {
            session.send("POST", &["api", "sync", "training"], Some(news))
        })?,
        None => false,
    };
    Ok(Response::SyncTraining {
        changed,
        delay: delay.get(),
    })
}

/// Gives nothing while there is no account whose results could be shown.
pub(in crate::ipc) fn apply(
    directory: &Path,
    account: &ZobristAccount,
    action: TrainingAccountAction,
) -> io::Result<Response> {
    #[derive(Deserialize)]
    struct Overview {
        training: TrainingAccount,
    }
    let delay = Cell::new(None);
    let Some(session) = Session::open(account, &delay) else {
        return match action {
            TrainingAccountAction::State => Ok(Response::TrainingAccount { training: None }),
            TrainingAccountAction::Save { .. } | TrainingAccountAction::DeleteAll => {
                Err(io::Error::other(NOT_NOW))
            }
        };
    };
    let state = || session.send::<Overview>("GET", &["api", "sync"], None::<()>);
    let overview = match action {
        TrainingAccountAction::State => {
            let training = state().map(|overview| overview.training);
            return Ok(Response::TrainingAccount { training });
        }
        TrainingAccountAction::Save { saving } => session.send(
            "PUT",
            &["api", "sync", "training"],
            Some(serde_json::json!({ "saving": saving })),
        ),
        TrainingAccountAction::DeleteAll => {
            delete_all(directory, &session.name, now()?, || {
                session.send("DELETE", &["api", "sync", "training"], None::<()>)
            })?;
            state()
        }
    };
    let overview = overview.ok_or_else(|| io::Error::other(NOT_NOW))?;
    Ok(Response::TrainingAccount {
        training: Some(overview.training),
    })
}

#[derive(Deserialize)]
struct Deleted {
    marker: String,
}

fn delete_all(
    directory: &Path,
    account: &str,
    now: u64,
    delete: impl FnOnce() -> Option<Deleted>,
) -> io::Result<()> {
    let _lock = lock_collection(directory, LOCK)?;
    let mut accounts = read_accounts(directory)?;
    hand_over(directory, &mut accounts, account, now)?;
    let Deleted { marker } = delete().ok_or_else(|| io::Error::other(NOT_NOW))?;
    forget::<PuzzleResults>(directory)?;
    forget::<Progress>(directory)?;
    accounts.accounts.insert(
        account.to_owned(),
        Known {
            marker: Some(marker),
            reads: READS,
            saved: BTreeSet::new(),
        },
    );
    publish_collection(&directory.join(FILE), &accounts)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    const NOON: u64 = 1_800_000_000;
    const DAY: u64 = 24 * 60 * 60;
    const START: &str = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -";
    const MATE: &str = "6k1/5ppp/8/8/8/8/5PPP/RR4K1 w - -";
    const OPENINGS: &str = "repertoire-training.json";
    const PUZZLES: &str = "puzzle-training.json";

    #[test]
    fn only_an_answer_that_can_change_soon_is_asked_for_again() {
        for status in [408, 429, 500, 502, 503] {
            assert_eq!(TrainingDelay::after(Ok(status)), Some(TrainingDelay::Busy));
        }
        assert_eq!(
            TrainingDelay::after(Err(CloudRefusal::Offline)),
            Some(TrainingDelay::Offline)
        );
        for status in [200, 401, 403, 404, 413] {
            assert_eq!(TrainingDelay::after(Ok(status)), None);
        }
    }

    /// The rules of issue 850 for one account. A marker is the round and the number of entries.
    struct Server {
        round: usize,
        entries: Vec<Value>,
        saving: bool,
        page: usize,
        full: bool,
        asked: usize,
    }

    impl Server {
        fn new() -> Self {
            Self {
                round: 0,
                entries: Vec::new(),
                saving: true,
                page: 100,
                full: false,
                asked: 0,
            }
        }

        fn answer(&mut self, news: &News<'_>) -> Value {
            self.asked += 1;
            let news = json!(news);
            let seen = news["marker"].as_str().and_then(|marker| {
                let (round, seen) = marker.split_once('-')?;
                Some((round.parse::<usize>().ok()?, seen.parse::<usize>().ok()?))
            });
            let (restart, from) = match seen {
                Some((round, seen)) if round == self.round && seen <= self.entries.len() => {
                    (None, seen)
                }
                Some((round, _)) if round < self.round => (Some("forget"), 0),
                _ => (Some("merge"), 0),
            };
            let mut answer: Vec<_> = self.entries[from..].to_vec();
            let more = answer.len() > self.page;
            answer.truncate(self.page);
            let mut seen = from + answer.len();
            let mut refused = Vec::new();
            if restart.is_none() && self.saving {
                for entry in news["entries"].as_array().unwrap() {
                    if self.full {
                        refused.push(json!({"id":entry["id"],"reason":"kindFull"}));
                    } else if self.entries.iter().all(|known| known["id"] != entry["id"]) {
                        self.entries.push(entry.clone());
                    }
                }
                if !more {
                    seen = self.entries.len();
                }
            }
            json!({
                "saving":self.saving,"restart":restart,"entries":answer,
                "marker":format!("{}-{seen}", self.round),"more":more,"refused":refused
            })
        }
    }

    struct Computer(tempfile::TempDir);

    impl Computer {
        fn new() -> io::Result<Self> {
            tempfile::tempdir().map(Self)
        }

        fn sync(&self, account: &str, server: &mut Server) -> io::Result<bool> {
            sync(self.0.path(), account, NOON, |news| {
                serde_json::from_value(server.answer(news)).unwrap()
            })
        }

        fn save(&self, file: &str, saved: &Value) -> io::Result<()> {
            fs::write(self.0.path().join(file), saved.to_string())
        }

        fn saved(&self, file: &str) -> Value {
            fs::read(self.0.path().join(file))
                .ok()
                .and_then(|bytes| serde_json::from_slice(&bytes).ok())
                .unwrap_or(Value::Null)
        }
    }

    fn answers(answers: &Value, due: u64, streak: u32) -> Value {
        json!({START:{"streak":streak,"due":due,"first":answers[0]["at"],"answers":answers}})
    }

    #[test]
    fn two_computers_end_with_the_same_results() -> io::Result<()> {
        let mut server = Server::new();
        let (one, other) = (Computer::new()?, Computer::new()?);
        let right = json!({"id":"oooooooooooooooA","at":NOON,"right":true});
        let missed = json!({"id":"oooooooooooooooB","at":NOON + DAY,"right":false});
        let solved = json!({"id":"pppppppppppppppA","at":NOON,"solved":true});
        one.save(OPENINGS, &answers(&json!([right]), NOON + 20 * 3600, 1))?;
        one.save(PUZZLES, &json!({MATE:[solved]}))?;
        other.save(OPENINGS, &answers(&json!([missed]), NOON + DAY + 600, 0))?;

        assert!(!one.sync("alice", &mut server)?);
        assert_eq!(
            json!(server.entries),
            json!([
                {"id":"pppppppppppppppA","body":{
                    "version":1,"type":"puzzle","position":MATE,"at":NOON,"solved":true}},
                {"id":"oooooooooooooooA","body":{
                    "version":1,"type":"opening","position":START,"at":NOON,"right":true}}
            ])
        );
        assert!(other.sync("alice", &mut server)?);
        assert!(one.sync("alice", &mut server)?);
        for computer in [&one, &other] {
            assert_eq!(
                computer.saved(OPENINGS),
                answers(&json!([right, missed]), NOON + DAY + 600, 0)
            );
            assert_eq!(computer.saved(PUZZLES), json!({MATE:[solved]}));
        }
        server.asked = 0;
        assert!(!one.sync("alice", &mut server)?);
        assert_eq!((server.asked, server.entries.len()), (1, 3));
        Ok(())
    }

    #[test]
    fn progress_of_an_older_version_goes_along() -> io::Result<()> {
        let mut server = Server::new();
        let (one, other) = (Computer::new()?, Computer::new()?);
        one.save(OPENINGS, &json!({START:{"streak":3,"due":NOON + 9}}))?;
        other.save(
            OPENINGS,
            &json!({START:{"streak":1,"due":NOON + 5,"first":NOON}}),
        )?;
        one.sync("alice", &mut server)?;
        assert_eq!(
            server.entries[0]["body"],
            json!({
                "version":1,"type":"openingStart","at":NOON,
                "positions":{START:{"streak":3,"due":NOON + 9}}
            })
        );
        other.sync("alice", &mut server)?;
        one.sync("alice", &mut server)?;
        for computer in [&one, &other] {
            let saved = computer.saved(OPENINGS);
            assert_eq!(saved[START]["streak"], 3);
            assert_eq!(saved[START]["due"], NOON + 9);
            assert_eq!(saved[START]["before"].as_array().map(Vec::len), Some(2));
        }
        Ok(())
    }

    #[test]
    fn a_computer_gets_a_long_list_in_parts_before_it_sends() -> io::Result<()> {
        let mut server = Server::new();
        server.page = 2;
        for number in 0..5 {
            server
                .entries
                .push(json!({"id":format!("ppppppppppppppp{number}"),"body":{
                "version":1,"type":"puzzle","position":MATE,"at":NOON + number,"solved":true}}));
        }
        let computer = Computer::new()?;
        let own = json!({"id":"pppppppppppppppX","at":NOON - 1,"solved":false});
        computer.save(PUZZLES, &json!({MATE:[own]}))?;
        assert!(computer.sync("alice", &mut server)?);
        let saved = computer.saved(PUZZLES);
        assert_eq!(saved[MATE].as_array().map(Vec::len), Some(6));
        assert_eq!(saved[MATE][0], own);
        assert_eq!(server.entries[5]["id"], "pppppppppppppppX");
        Ok(())
    }

    #[test]
    fn deleted_results_are_gone_on_the_other_computer() -> io::Result<()> {
        let mut server = Server::new();
        let (one, other) = (Computer::new()?, Computer::new()?);
        let solved = json!({"id":"pppppppppppppppA","at":NOON,"solved":true});
        one.save(PUZZLES, &json!({MATE:[solved]}))?;
        one.sync("alice", &mut server)?;
        other.sync("alice", &mut server)?;
        delete_all(one.0.path(), "alice", NOON, || {
            server.round = 1;
            server.entries.clear();
            Some(Deleted {
                marker: "1-0".to_owned(),
            })
        })?;
        assert!(!one.sync("alice", &mut server)?);
        assert!(other.sync("alice", &mut server)?);
        assert_eq!(
            json!([one.saved(PUZZLES), other.saved(PUZZLES)]),
            json!([null, null])
        );
        assert_eq!(server.entries.len(), 0);

        let refused = delete_all(one.0.path(), "alice", NOON, || None).unwrap_err();
        assert_eq!(
            refused.to_string(),
            "Your Zobrist account did not answer. Try again later."
        );
        Ok(())
    }

    #[test]
    fn a_server_from_a_backup_gets_what_it_lost() -> io::Result<()> {
        let mut server = Server::new();
        let computer = Computer::new()?;
        let solved = json!({"id":"pppppppppppppppA","at":NOON,"solved":true});
        computer.save(PUZZLES, &json!({MATE:[solved]}))?;
        computer.sync("alice", &mut server)?;
        server.entries.clear();
        assert!(!computer.sync("alice", &mut server)?);
        assert_eq!(server.entries.len(), 1);
        Ok(())
    }

    #[test]
    fn accounts_on_one_computer_stay_apart() -> io::Result<()> {
        let (mut alice, mut bob) = (Server::new(), Server::new());
        let computer = Computer::new()?;
        let solved = json!({"id":"pppppppppppppppA","at":NOON,"solved":true});
        computer.save(PUZZLES, &json!({MATE:[solved]}))?;
        computer.save(OPENINGS, &json!({START:{"streak":3,"due":NOON + 9}}))?;
        computer.sync("alice", &mut alice)?;

        assert!(computer.sync("bob", &mut bob)?);
        assert_eq!(bob.entries.len(), 0);
        assert_eq!(
            json!([computer.saved(PUZZLES), computer.saved(OPENINGS)]),
            json!([null, null])
        );

        assert!(computer.sync("alice", &mut alice)?);
        assert_eq!(computer.saved(PUZZLES), json!({MATE:[solved]}));
        assert_eq!(computer.saved(OPENINGS)[START]["streak"], 3);
        assert_eq!(alice.entries.len(), 2);
        Ok(())
    }

    #[test]
    fn results_wait_while_the_account_takes_none() -> io::Result<()> {
        let mut server = Server::new();
        let computer = Computer::new()?;
        let solved = json!({"id":"pppppppppppppppA","at":NOON,"solved":true});
        computer.save(PUZZLES, &json!({MATE:[solved]}))?;
        assert!(!sync(computer.0.path(), "alice", NOON, |_| None)?);
        server.saving = false;
        assert!(!computer.sync("alice", &mut server)?);
        server.saving = true;
        server.full = true;
        computer.sync("alice", &mut server)?;
        assert_eq!(server.entries.len(), 0);
        assert_eq!(computer.saved(PUZZLES), json!({MATE:[solved]}));
        server.full = false;
        computer.sync("alice", &mut server)?;
        assert_eq!(server.entries.len(), 1);
        Ok(())
    }

    #[test]
    fn entries_of_a_newer_app_are_left_in_place() -> io::Result<()> {
        let mut server = Server::new();
        server.entries = vec![
            json!({"id":"aaaaaaaaaaaaaaaA","body":{"version":1,"type":"rating","value":1500}}),
            json!({"id":"aaaaaaaaaaaaaaaB","body":{
                "version":2,"type":"puzzle","position":MATE,"at":NOON,"solved":true}}),
            json!({"id":"aaaaaaaaaaaaaaaC","body":{
                "version":1,"type":"puzzle","position":"nonsense","at":NOON,"solved":true}}),
            json!({"id":"aaaaaaaaaaaaaaaD","body":{
                "version":1,"type":"puzzle","position":MATE,"at":NOON,"solved":true,"new":[1]}}),
        ];
        let computer = Computer::new()?;
        assert!(computer.sync("alice", &mut server)?);
        assert_eq!(
            computer.saved(PUZZLES),
            json!({MATE:[{"id":"aaaaaaaaaaaaaaaD","at":NOON,"solved":true}]})
        );
        assert_eq!(server.entries.len(), 4);

        // The next app that can read more goes through the list again.
        let mut accounts = computer.saved(FILE);
        accounts["accounts"]["alice"]["reads"] = json!(0);
        computer.save(FILE, &accounts)?;
        fs::remove_file(computer.0.path().join(PUZZLES))?;
        assert!(computer.sync("alice", &mut server)?);
        Ok(())
    }

    #[test]
    fn a_puzzle_of_lichess_keeps_its_name_and_rating() -> io::Result<()> {
        let body = json!({
            "version":1,"type":"puzzle","position":MATE,"at":NOON,"solved":true,
            "lichess":{"id":"00008","rating":1866,"deviation":76}
        });
        let received = Received {
            id: "aaaaaaaaaaaaaaaA".into(),
            body: body.clone(),
        };
        let computer = tempfile::tempdir()?;
        let entries: Vec<_> = received.read().into_iter().collect();
        assert!(take::<PuzzleResults>(computer.path(), &entries, NOON)?);
        let listed = list::<PuzzleResults>(computer.path(), NOON)?;
        assert_eq!(
            serde_json::to_value(listed)?,
            json!([{"id":"aaaaaaaaaaaaaaaA","body":body}])
        );
        Ok(())
    }
}
