//! Opening statistics for a standard chess position.

use reqwest::Url;
use reqwest::blocking::{Client, RequestBuilder};
use serde_json::Value;

use super::{Endpoint, FetchError, REQUEST_TIMEOUT, read_response, request};

const MOVE_LIMIT: usize = 12;

/// The two standard chess databases in the opening explorer.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ExplorerSource {
    /// Over-the-board master games.
    Masters,
    /// Rated games played on Lichess.
    Online,
}

impl ExplorerSource {
    pub(super) fn request(
        self,
        client: &Client,
        host: &str,
        fen: &str,
        token: &str,
    ) -> Result<RequestBuilder, FetchError> {
        let path = match self {
            Self::Masters => "masters",
            Self::Online => "lichess",
        };
        let mut url = Url::parse_with_params(
            &format!("{host}/{path}"),
            [
                ("fen", fen),
                ("moves", &MOVE_LIMIT.to_string()),
                ("topGames", "0"),
            ],
        )
        .map_err(|_| FetchError::Unavailable)?;
        if self == Self::Online {
            url.query_pairs_mut().append_pair("recentGames", "0");
        }
        Ok(client.get(url).bearer_auth(token))
    }
}

/// Game counts from White's perspective, including positions with no games.
#[derive(Debug, Eq, PartialEq)]
pub struct ExplorerStats {
    /// White wins.
    pub white: u64,
    /// Drawn games.
    pub draws: u64,
    /// Black wins.
    pub black: u64,
}

impl ExplorerStats {
    fn parse(value: &Value) -> Option<Self> {
        let white = value["white"].as_u64()?;
        let draws = value["draws"].as_u64()?;
        let black = value["black"].as_u64()?;
        // The view must be able to display even the position total exactly.
        (white.checked_add(draws)?.checked_add(black)? < 1 << 53).then_some(Self {
            white,
            draws,
            black,
        })
    }
}

/// One of the most frequently played continuations.
#[derive(Debug, Eq, PartialEq)]
pub struct ExplorerMove {
    /// UCI coordinates for validation on the requesting board.
    pub uci: String,
    /// Outcomes of games continuing with this move.
    pub stats: ExplorerStats,
}

/// The position totals include moves outside the requested limit.
#[derive(Debug, Eq, PartialEq)]
pub struct ExplorerResult {
    /// Outcomes of games reaching this position.
    pub stats: ExplorerStats,
    /// Continuations in database order.
    pub moves: Vec<ExplorerMove>,
}

/// Request aggregate statistics only, using the connected account's grant.
pub fn lookup_explorer(
    source: ExplorerSource,
    fen: &str,
    token: &str,
) -> Result<ExplorerResult, FetchError> {
    let bytes = request(
        Endpoint::Explorer(source, fen, token),
        "application/json",
        Some(REQUEST_TIMEOUT),
        read_response,
    )?;
    parse(&bytes).ok_or(FetchError::Unavailable)
}

fn parse(bytes: &[u8]) -> Option<ExplorerResult> {
    let value: Value = serde_json::from_slice(bytes).ok()?;
    let stats = ExplorerStats::parse(&value)?;
    let rows = value["moves"].as_array()?;
    if rows.len() > MOVE_LIMIT {
        return None;
    }
    let mut remaining = [stats.white, stats.draws, stats.black];
    let mut moves = Vec::new();
    for row in rows {
        let stats = ExplorerStats::parse(row)?;
        if stats.white + stats.draws + stats.black == 0 {
            return None;
        }
        for (left, count) in remaining
            .iter_mut()
            .zip([stats.white, stats.draws, stats.black])
        {
            *left = left.checked_sub(count)?;
        }
        moves.push(ExplorerMove {
            uci: row["uci"].as_str()?.to_owned(),
            stats,
        });
    }
    Some(ExplorerResult { stats, moves })
}

#[cfg(test)]
mod tests {
    use super::*;
    use reqwest::header::AUTHORIZATION;

    #[test]
    fn only_the_authorization_header_identifies_the_account() {
        let client = Client::new();
        for (source, expected) in [
            (
                ExplorerSource::Masters,
                "https://explorer.lichess.org/masters?fen=test+fen&moves=12&topGames=0",
            ),
            (
                ExplorerSource::Online,
                "https://explorer.lichess.org/lichess?fen=test+fen&moves=12&topGames=0&recentGames=0",
            ),
        ] {
            let request = source
                .request(
                    &client,
                    "https://explorer.lichess.org",
                    "test fen",
                    "fixture",
                )
                .unwrap()
                .build()
                .unwrap();
            assert_eq!(request.url().as_str(), expected);
            assert_eq!(request.headers()[AUTHORIZATION], "Bearer fixture");
            assert!(request.headers()[AUTHORIZATION].is_sensitive());
        }
    }

    #[test]
    fn large_totals_include_games_outside_the_move_list() {
        let result = parse(
            br#"{"white":5200000000,"draws":400000000,"black":4600000000,
            "moves":[{"uci":"e2e4","san":"e4","white":987,"draws":654,"black":321}],
            "topGames":[],"recentGames":[]}"#,
        )
        .unwrap();
        assert_eq!(result.stats.white, 5_200_000_000);
        assert_eq!(
            result.moves,
            [ExplorerMove {
                uci: "e2e4".to_owned(),
                stats: ExplorerStats {
                    white: 987,
                    draws: 654,
                    black: 321
                }
            }]
        );
        assert_eq!(
            parse(br#"{"white":0,"draws":0,"black":0,"moves":[]}"#)
                .unwrap()
                .moves,
            []
        );
    }

    #[test]
    fn incomplete_or_inconsistent_statistics_never_reach_the_board() {
        for text in [
            r#"{"white":2,"draws":1,"black":1}"#,
            r#"{"white":18446744073709551615,"draws":1,"black":1,"moves":[]}"#,
            r#"{"white":1,"draws":1,"black":1,"moves":[{"uci":"d2d4","white":2,"draws":0,"black":0}]}"#,
            r#"{"white":1,"draws":1,"black":1,"moves":[{"uci":"d2d4","white":1,"draws":0}]}"#,
        ] {
            assert_eq!(parse(text.as_bytes()), None);
        }
    }
}
