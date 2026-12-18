//! On-demand lookups in the public Lichess evaluation database.

use std::collections::VecDeque;
use std::num::NonZeroI32;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde_json::Value;

use super::{Endpoint, FetchError, read_response, request};

/// Stored score from White's point of view, including when Black moves next.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CloudScore {
    /// Hundredths of a pawn.
    Centipawns(i32),
    /// Signed moves to mate. A negative value means Black wins.
    Mate(NonZeroI32),
}

/// The stored search depth and its principal variations.
///
/// Only a checked response can supply an evaluation.
///
/// ```compile_fail
/// use zobrist_online::CloudEvaluation;
/// let empty = CloudEvaluation { depth: 0, lines: vec![] };
/// ```
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CloudEvaluation {
    depth: u32,
    lines: Vec<(CloudScore, Vec<String>)>,
}

struct Cached {
    fen: String,
    saved: Instant,
    evaluation: Option<CloudEvaluation>,
}

struct Lookups {
    recent: VecDeque<Cached>,
    last_attempt: Option<Instant>,
}

static LOOKUPS: Mutex<Lookups> = Mutex::new(Lookups {
    recent: VecDeque::new(),
    last_attempt: None,
});

/// Look up one standard chess position. A missing evaluation is a cacheable answer.
/// Never queue requests behind a previous click or another site operation.
pub fn lookup_cloud(fen: &str) -> Result<Option<CloudEvaluation>, FetchError> {
    let mut lookups = LOOKUPS.try_lock().map_err(|_| FetchError::Unavailable)?;
    let Lookups {
        recent,
        last_attempt,
    } = &mut *lookups;
    recent.retain(|entry| entry.saved.elapsed() < Duration::from_secs(300));
    if let Some(entry) = recent.iter().find(|entry| entry.fen == fen) {
        return Ok(entry.evaluation.clone());
    }
    if last_attempt.is_some_and(|time| time.elapsed() < Duration::from_secs(2)) {
        return Err(FetchError::Unavailable);
    }
    *last_attempt = Some(Instant::now());
    let evaluation = match request(
        Endpoint::Cloud(fen),
        "application/json",
        Some(Duration::from_secs(10)),
        read_response,
    ) {
        Ok(bytes) => {
            Some(CloudEvaluation::from_response(&bytes, fen).ok_or(FetchError::Unavailable)?)
        }
        Err(FetchError::NotFound) => None,
        Err(FetchError::RateLimited) => {
            // The site-wide cooldown takes precedence over our brief click guard.
            *last_attempt = None;
            return Err(FetchError::RateLimited);
        }
        Err(error) => return Err(error),
    };
    if recent.len() == 32 {
        recent.pop_front();
    }
    recent.push_back(Cached {
        fen: fen.to_owned(),
        saved: Instant::now(),
        evaluation: evaluation.clone(),
    });
    Ok(evaluation)
}

impl CloudEvaluation {
    /// Depth in plies.
    #[must_use]
    pub fn depth(&self) -> u32 {
        self.depth
    }

    /// Take the scored UCI variations in Lichess order for legal replay on the board.
    #[must_use]
    pub fn into_lines(self) -> Vec<(CloudScore, Vec<String>)> {
        self.lines
    }

    /// Read up to five stored variations from the response for this exact FEN.
    #[must_use]
    pub fn from_response(bytes: &[u8], fen: &str) -> Option<Self> {
        let result: Value = serde_json::from_slice(bytes).ok()?;
        if result["fen"].as_str()? != fen {
            return None;
        }
        let depth = u32::try_from(result["depth"].as_u64()?).ok()?;
        let lines = result["pvs"]
            .as_array()?
            .iter()
            .take(5)
            .filter_map(|row| {
                let score = match (row.get("cp"), row.get("mate")) {
                    (Some(value), None) => {
                        CloudScore::Centipawns(i32::try_from(value.as_i64()?).ok()?)
                    }
                    (None, Some(value)) => {
                        let moves = i32::try_from(value.as_i64()?).ok()?;
                        CloudScore::Mate(NonZeroI32::new(moves)?)
                    }
                    _ => return None,
                };
                let moves: Vec<_> = row["moves"]
                    .as_str()?
                    .split_ascii_whitespace()
                    .take(257)
                    .map(str::to_owned)
                    .collect();
                (1..=256).contains(&moves.len()).then_some((score, moves))
            })
            .collect::<Vec<_>>();
        (depth > 0 && !lines.is_empty()).then_some(Self { depth, lines })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_scored_lines_for_the_requested_position_survive() {
        let reply = br#"{"fen":"position","depth":41,"pvs":[
            {"moves":"e2e4"},{"moves":"d2d4","cp":0,"mate":1},
            {"moves":" ","cp":5},{"moves":"g1f3","cp":0},{"moves":"c2c4","mate":-4},
            {"moves":"f2f4","cp":9}
        ]}"#;
        assert_eq!(CloudEvaluation::from_response(reply, "elsewhere"), None);
        assert_eq!(
            CloudEvaluation::from_response(reply, "position"),
            Some(CloudEvaluation {
                depth: 41,
                lines: vec![
                    (CloudScore::Centipawns(0), vec!["g1f3".into()]),
                    (
                        CloudScore::Mate(NonZeroI32::new(-4).unwrap()),
                        vec!["c2c4".into()]
                    ),
                ],
            })
        );
        for invalid in [
            r#"{"fen":"x","depth":9,"pvs":[]}"#,
            r#"{"fen":"x","depth":9,"pvs":[{"moves":"e2e4"}]}"#,
            r#"{"fen":"x","depth":9,"pvs":[{"moves":"e2e4","cp":"12"}]}"#,
            r#"{"fen":"x","depth":9,"pvs":[{"moves":"e2e4","mate":0}]}"#,
            r#"{"fen":"x","pvs":[{"moves":"e2e4","cp":12}]}"#,
        ] {
            assert_eq!(
                CloudEvaluation::from_response(invalid.as_bytes(), "x"),
                None
            );
        }
    }
}
