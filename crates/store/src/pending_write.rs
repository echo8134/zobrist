//! Publication and cleanup of a file being prepared by a desktop task.

use std::io;
use std::path::Path;
use std::sync::{Arc, Condvar, Mutex, PoisonError, Weak};

use crate::{PgnReport, StagingDirectory};

enum Phase {
    Preparing(Vec<Weak<StagingDirectory>>),
    Publishing,
    Finished,
    Abandoned(Vec<Weak<StagingDirectory>>),
}

/// The right to publish a staged write. Its owner can abandon the work before publication.
pub struct PendingWrite {
    phase: Mutex<Phase>,
    finished: Condvar,
    progress: Mutex<Progress>,
}

#[derive(Default)]
struct Progress {
    games: u64,
    problems: usize,
    first_problem: Option<String>,
}

impl Default for PendingWrite {
    fn default() -> Self {
        Self {
            phase: Mutex::new(Phase::Preparing(Vec::new())),
            finished: Condvar::new(),
            progress: Mutex::default(),
        }
    }
}

impl PendingWrite {
    pub(super) fn record_pgn_progress(&self, report: &PgnReport, diagnostic: Option<&str>) {
        let mut progress = self.progress.lock().unwrap_or_else(PoisonError::into_inner);
        progress.games = report.games;
        progress.problems = report.problems;
        if progress.first_problem.is_none() {
            progress.first_problem = diagnostic.map(str::to_owned);
        }
    }

    /// Games read, problems and first diagnostic in the latest PGN import update.
    /// During conversion counts may lag by up to 255 games.
    #[must_use]
    pub fn pgn_progress(&self) -> (u64, usize, Option<String>) {
        let progress = self.progress.lock().unwrap_or_else(PoisonError::into_inner);
        (
            progress.games,
            progress.problems,
            progress.first_problem.clone(),
        )
    }

    pub(super) fn stage<T>(
        &self,
        target: &Path,
        create: impl FnOnce(Arc<StagingDirectory>) -> io::Result<T>,
    ) -> io::Result<T> {
        self.prepare(|directories| {
            StagingDirectory::sweep(target);
            let directory = Arc::new(StagingDirectory::beside(target)?);
            directory.claim();
            directories.push(Arc::downgrade(&directory));
            create(directory)
        })
    }

    pub(super) fn prepare<T>(
        &self,
        work: impl FnOnce(&mut Vec<Weak<StagingDirectory>>) -> io::Result<T>,
    ) -> io::Result<T> {
        let mut phase = self.phase.lock().unwrap_or_else(PoisonError::into_inner);
        let Phase::Preparing(directories) = &mut *phase else {
            return Err(io::ErrorKind::Interrupted.into());
        };
        work(directories)
    }

    /// Returns an interruption if the owner may no longer prepare a write.
    pub fn check(&self) -> io::Result<()> {
        self.prepare(|_| Ok(()))
    }

    /// Claims the right to publish unless the owner has already abandoned this write.
    /// After success the owner must call `finish` even if publication fails.
    pub fn begin_publication(&self) -> io::Result<()> {
        let mut phase = self.phase.lock().unwrap_or_else(PoisonError::into_inner);
        if matches!(*phase, Phase::Abandoned(_) | Phase::Finished) {
            return Err(io::ErrorKind::Interrupted.into());
        }
        *phase = Phase::Publishing;
        Ok(())
    }

    /// Prevents the operation from publishing if it is still staging.
    pub fn abandon(&self) {
        self.try_abandon();
    }

    /// Returns true only if this call revoked permission before publication.
    pub fn try_abandon(&self) -> bool {
        let mut phase = self.phase.lock().unwrap_or_else(PoisonError::into_inner);
        if let Phase::Preparing(directories) = &mut *phase {
            *phase = Phase::Abandoned(std::mem::take(directories));
            return true;
        }
        false
    }

    /// Removes abandoned stages even if input is blocked. Waits for the owner when
    /// publication had already started, including updates to the database catalog.
    pub fn finish_abandoning(&self) {
        let phase = self.phase.lock().unwrap_or_else(PoisonError::into_inner);
        let phase = self
            .finished
            .wait_while(phase, |phase| matches!(phase, Phase::Publishing))
            .unwrap_or_else(PoisonError::into_inner);
        if let Phase::Abandoned(directories) = &*phase {
            for directory in directories.iter().filter_map(Weak::upgrade) {
                directory.remove();
            }
        }
    }

    /// Called by the owner after its last write, including any catalog update.
    pub fn finish(&self) {
        *self.phase.lock().unwrap_or_else(PoisonError::into_inner) = Phase::Finished;
        self.finished.notify_all();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancellation_cannot_hide_a_publication_already_in_progress() -> io::Result<()> {
        let task = PendingWrite::default();
        task.begin_publication()?;
        assert!(!task.try_abandon());
        task.finish();
        assert!(!task.try_abandon());
        Ok(())
    }
}
