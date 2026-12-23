//! Private records of failed analysis saves. A record holds only fixed classifications, so the
//! reference that a player passes on reveals nothing about the player or the game.

use std::env;
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;
use tempfile::NamedTempFile;

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Action {
    Create,
    Update,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Step {
    GenerateId,
    ListVersions,
    ReadVersion,
    AdvanceVersion,
    CreateDirectory,
    StageVersion,
    WriteVersion,
    SyncVersion,
    PublishVersion,
    RunTask,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Category {
    PermissionDenied,
    ReadOnly,
    StorageFull,
    Missing,
    Damaged,
    VersionLimit,
    Interrupted,
    Other,
}

impl Category {
    pub(super) fn of(error: &io::Error) -> Self {
        [
            (ErrorKind::PermissionDenied, Self::PermissionDenied),
            (ErrorKind::ReadOnlyFilesystem, Self::ReadOnly),
            (ErrorKind::StorageFull, Self::StorageFull),
            (ErrorKind::QuotaExceeded, Self::StorageFull),
            (ErrorKind::NotFound, Self::Missing),
        ]
        .into_iter()
        .find(|(kind, _)| *kind == error.kind())
        .map_or(Self::Other, |(_, category)| category)
    }
}

#[derive(Serialize)]
struct Record<'a> {
    time: String,
    reference: &'a str,
    release: &'static str,
    action: Action,
    step: Step,
    category: Category,
}

#[derive(Clone)]
pub(super) struct SaveDiagnostics {
    directory: PathBuf,
}

impl SaveDiagnostics {
    pub(super) fn from_environment() -> Result<Option<Self>, &'static str> {
        env::var_os("ZOBRIST_SAVE_DIAGNOSTICS")
            .filter(|directory| !directory.is_empty())
            .map(|directory| Self::open(Path::new(&directory)))
            .transpose()
    }

    pub(super) fn open(directory: &Path) -> Result<Self, &'static str> {
        let invalid = "Expected ZOBRIST_SAVE_DIAGNOSTICS to name an existing private directory.";
        let directory = directory.canonicalize().map_err(|_| invalid)?;
        stage(&directory).map_err(|_| invalid)?;
        Ok(Self { directory })
    }

    /// Returns a reference only once its record is stored.
    pub(super) fn record(&self, action: Action, step: Step, category: Category) -> Option<String> {
        let mut random = [0; 6];
        getrandom::fill(&mut random).ok()?;
        let reference = hex::encode_upper(random);
        self.write(&reference, action, step, category).ok()?;
        Some(reference)
    }

    pub(super) fn write(
        &self,
        reference: &str,
        action: Action,
        step: Step,
        category: Category,
    ) -> io::Result<()> {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(io::Error::other)?;
        let record = Record {
            time: utc(now.as_secs()),
            reference,
            release: env!("CARGO_PKG_VERSION"),
            action,
            step,
            category,
        };
        let mut staged = stage(&self.directory)?;
        serde_json::to_writer(&mut staged, &record)?;
        staged.as_file().sync_all()?;
        staged
            .persist_noclobber(self.directory.join(format!("{reference}.json")))
            .map_err(|error| error.error)?;
        Ok(())
    }
}

/// Creates an empty file for the server account alone. Permissions can change while the server
/// runs, so every record checks the directory again.
fn stage(directory: &Path) -> io::Result<NamedTempFile> {
    let staged = NamedTempFile::new_in(directory)?;
    // The standard library cannot read a Windows access list. Files there inherit the directory's.
    #[cfg(unix)]
    {
        use std::fs;
        use std::os::unix::fs::MetadataExt as _;
        let folder = fs::metadata(directory)?;
        let file = staged.as_file().metadata()?;
        if folder.mode() & 0o077 != 0 || file.mode() & 0o077 != 0 || folder.uid() != file.uid() {
            return Err(ErrorKind::PermissionDenied.into());
        }
    }
    Ok(staged)
}

pub(super) fn utc(seconds: u64) -> String {
    let leap_day = |year: u64| {
        u64::from(year.is_multiple_of(4) && !year.is_multiple_of(100) || year.is_multiple_of(400))
    };
    let mut year = 1970;
    let mut day = seconds / 86_400;
    while day >= 365 + leap_day(year) {
        day -= 365 + leap_day(year);
        year += 1;
    }
    let mut month = 1;
    for length in [
        31,
        28 + leap_day(year),
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
        31,
    ] {
        if day < length {
            break;
        }
        day -= length;
        month += 1;
    }
    format!(
        "{year}-{month:02}-{:02}T{:02}:{:02}:{:02}Z",
        day + 1,
        seconds / 3_600 % 24,
        seconds / 60 % 60,
        seconds % 60
    )
}
