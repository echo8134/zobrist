//! A restored copy of the accounts still has what was deleted after it was made. The backup marks
//! it with a file, and no server starts with it until the deletions are repeated.

use std::collections::HashSet;
use std::error::Error;
use std::fs;
use std::io::ErrorKind;
use std::ops::Range;
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::Arguments;
use crate::activity::Activity;
use crate::deletions::{self, Deletion, List, settle};
use crate::engine::Remote;
use crate::log::Event;
use crate::storage::{Limits, SignUp, Storage};
use crate::training;

const MARKER: &str = "restored";
/// No account ID has a space.
const SERVER: &str = "The server";

/// How many deletions of each kind were repeated.
#[derive(Clone, Copy, Default, Deserialize, Serialize)]
pub(super) struct Repeated {
    accounts: u64,
    /// An entry in the log from before analyses were counted has none.
    #[serde(default)]
    analyses: u64,
    training: u64,
}

pub(super) fn refuse(accounts: &Path) -> Result<(), Box<dyn Error>> {
    if accounts.join(MARKER).try_exists()? {
        return Err(
            "These accounts come from a backup and can have what was deleted since. \
             Run --repeat-deletions with the newest list of deletions first."
                .into(),
        );
    }
    Ok(())
}

/// Reads numbers such as 5-9, both included.
pub(super) fn numbers(text: &str) -> Result<Range<u64>, String> {
    text.split_once('-')
        .and_then(|(first, last)| {
            let after = last.parse::<u64>().ok()?.checked_add(1)?;
            Some(first.parse().ok()?..after)
        })
        .filter(|numbers| !numbers.is_empty())
        .ok_or_else(|| "Expected two numbers such as 5-9.".into())
}

/// After a stop in between, the same call starts again and leaves the same accounts.
pub(super) fn repeat(arguments: &Arguments, newest: &Path) -> Result<Repeated, Box<dyn Error>> {
    let folder = arguments.config.with_added_extension("analyses");
    if !folder.join(MARKER).try_exists()? {
        return Err("Only accounts from a backup can have deletions to repeat. \
             They lie beside an empty file with the name restored."
            .into());
    }
    let text = fs::read_to_string(newest)?;
    let newest = List::parse(&text)?;
    let known = List::beside(&folder)?;
    if newest.next() < known.next() {
        return Err("The copy knows more deletions than this list. Take the newest one.".into());
    }
    let missing = known.next()..newest.first();
    if !missing.is_empty() && arguments.without.as_ref() != Some(&missing) {
        let numbers = format!("{}-{}", missing.start, missing.end - 1);
        return Err(format!(
            "The copy does not know the deletions {numbers}, and the list does not have them any \
             more. Add --without {numbers} to go on without them."
        )
        .into());
    }

    let mut repeated = Repeated::default();
    for entry in newest.since(known.next()) {
        match entry.deletion {
            Deletion::Account => repeated.accounts += 1,
            Deletion::Analysis { .. } => repeated.analyses += 1,
            Deletion::Training { .. } => repeated.training += 1,
            Deletion::Unknown(_) => {
                return Err(
                    "Only a newer version of the server can repeat all of these deletions.".into(),
                );
            }
        }
    }
    let storage = Storage::open(
        folder.clone(),
        Limits::default(),
        SignUp::default(),
        HashSet::new(),
    )?;
    let activity = Activity::open(storage.clone());
    let engine = Remote::open(storage.clone(), arguments.engine_socket.clone());
    storage
        .log()
        .add(SERVER, Event::DeletionsRepeated(repeated))?;
    for entry in newest.since(known.next()) {
        let name = hex::encode(entry.account);
        match entry.deletion {
            Deletion::Account => {
                // Only the record in the folder has the ID, so the folder goes last.
                if let Some(id) = storage.id(&name) {
                    let _writing = activity.writing();
                    activity.forget(&id)?;
                    engine
                        .forget(&id)
                        .map_err(|_| "Cannot change the hours of the engine.")?;
                }
                storage.remove_again(&name)?;
            }
            Deletion::Analysis { analysis } => {
                let analysis = folder.join(name).join(hex::encode(analysis));
                match fs::remove_dir_all(analysis) {
                    Err(error) if error.kind() != ErrorKind::NotFound => return Err(error.into()),
                    _ => {}
                }
            }
            Deletion::Training { round } => training::forget(&folder.join(name), round)?,
            // Refused above.
            Deletion::Unknown(_) => {}
        }
    }
    // Ext4 and XFS keep the order of these changes, so a power cut never leaves the new list
    // without the deletions, or no marker without the new list.
    deletions::replace(&folder, &text)?;
    fs::remove_file(folder.join(MARKER))?;
    settle(&folder)?;
    Ok(repeated)
}
