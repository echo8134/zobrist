//! Opening statistics for a standard chess position.

use reqwest::Url;
use reqwest::blocking::{Client, RequestBuilder};
use serde_json::Value;

use super::{Endpoint, FetchError, REQUEST_TIMEOUT, read_response, request};

const MOVE_LIMIT: usize = 12;
const MASTER_LIMIT: usize = 15;
const ONLINE_LIMIT: usize = 4;

/// The two standard chess databases in the opening explorer.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ExplorerSource {
    /// Over-the-board master games.
    Masters,
    /// Rated games played on Lichess.
    Online,
}

const SPEEDS: [&str; 6] = [
    "ultraBullet",
    "bullet",
    "blitz",
    "rapid",
    "classical",
    "correspondence",
];
const RATINGS: [u16; 9] = [0, 1000, 1200, 1400, 1600, 1800, 2000, 2200, 2500];

fn selection<T: PartialEq<U>, U, const N: usize>(
    selected: Option<&[T]>,
    groups: &[U; N],
) -> Option<[bool; N]> {
    let Some(values) = selected else {
        return Some([true; N]);
    };
    if values.is_empty() || values.len() > N {
        return None;
    }
    let mut included = [false; N];
    for value in values {
        let index = groups.iter().position(|group| value == group)?;
        if included[index] {
            return None;
        }
        included[index] = true;
    }
    Some(included)
}

fn list<T: ToString, const N: usize>(selected: [bool; N], groups: [T; N]) -> Option<String> {
    (selected != [true; N]).then(|| {
        groups
            .into_iter()
            .zip(selected)
            .filter(|(_, included)| *included)
            .map(|(value, _)| value.to_string())
            .collect::<Vec<_>>()
            .join(",")
    })
}

/// Filters applied by the explorer before it counts moves or selects games.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ExplorerFilters {
    source: ExplorerSource,
    since: Option<u16>,
    until: Option<u16>,
    since_month: Option<u8>,
    until_month: Option<u8>,
    speeds: [bool; SPEEDS.len()],
    ratings: [bool; RATINGS.len()],
}

impl ExplorerFilters {
    /// Parse the provider's year, speed and rating groups before reading a grant.
    #[must_use]
    pub fn new(
        source: ExplorerSource,
        since: Option<u16>,
        until: Option<u16>,
        speeds: Option<&[String]>,
        ratings: Option<&[u16]>,
    ) -> Option<Self> {
        if since.unwrap_or(1) > until.unwrap_or(9999)
            || since == Some(0)
            || until.is_some_and(|year| year > 9999)
            || (source == ExplorerSource::Masters && (speeds.is_some() || ratings.is_some()))
        {
            return None;
        }
        Some(Self {
            source,
            since,
            until,
            since_month: None,
            until_month: None,
            speeds: selection(speeds, &SPEEDS)?,
            ratings: selection(ratings, &RATINGS)?,
        })
    }

    /// Online month bounds refine their respective inclusive years.
    #[must_use]
    pub fn with_months(mut self, since: Option<u8>, until: Option<u8>) -> Option<Self> {
        for (year, month) in [(self.since, since), (self.until, until)] {
            if let Some(month) = month
                && (self.source != ExplorerSource::Online
                    || year.is_none()
                    || !(1..=12).contains(&month))
            {
                return None;
            }
        }
        if self.since == self.until && since.unwrap_or(1) > until.unwrap_or(12) {
            return None;
        }
        self.since_month = since;
        self.until_month = until;
        Some(self)
    }

    pub(super) fn request(
        self,
        client: &Client,
        host: &str,
        fen: &str,
        token: &str,
    ) -> Result<RequestBuilder, FetchError> {
        let (path, top) = match self.source {
            ExplorerSource::Masters => ("masters", MASTER_LIMIT),
            ExplorerSource::Online => ("lichess", ONLINE_LIMIT),
        };
        let mut url = Url::parse_with_params(
            &format!("{host}/{path}"),
            [
                ("fen", fen),
                ("moves", &MOVE_LIMIT.to_string()),
                ("topGames", &top.to_string()),
            ],
        )
        .map_err(|_| FetchError::Unavailable)?;
        if self.source == ExplorerSource::Online {
            url.query_pairs_mut()
                .append_pair("recentGames", &ONLINE_LIMIT.to_string());
        }
        for (name, year, month) in [
            ("since", self.since, self.since_month),
            ("until", self.until, self.until_month),
        ] {
            if let Some(year) = year {
                let bound = match month {
                    Some(month) => format!("{year:04}-{month:02}"),
                    None => format!("{year:04}"),
                };
                url.query_pairs_mut().append_pair(name, &bound);
            }
        }
        if let Some(speeds) = list(self.speeds, SPEEDS) {
            url.query_pairs_mut().append_pair("speeds", &speeds);
        }
        if let Some(ratings) = list(self.ratings, RATINGS) {
            url.query_pairs_mut().append_pair("ratings", &ratings);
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

/// One of the provider's game references, without any provider-supplied link.
#[derive(Debug, Eq, PartialEq)]
pub struct ExplorerGame {
    /// Eight alphanumeric characters.
    pub id: String,
    /// The continuation at the requested position.
    pub uci: String,
    /// White's name and rating, when known.
    pub white: String,
    /// Black's name and rating, when known.
    pub black: String,
    /// PGN result.
    pub result: &'static str,
    /// Month or year, when known.
    pub date: String,
    /// Event, site and round or online time control category.
    pub event: String,
    /// Recent game rather than a top game.
    pub recent: bool,
}

fn player(value: &Value) -> Option<String> {
    let name = value["name"].as_str()?;
    Some(
        match value["rating"].as_u64().filter(|rating| *rating > 0) {
            Some(rating) => format!("{name} ({rating})"),
            None => name.to_owned(),
        },
    )
}

fn sample(value: &Value, recent: bool) -> Option<ExplorerGame> {
    let id = value["id"].as_str()?;
    if !super::valid_id(id) {
        return None;
    }
    let winner = value.get("winner")?;
    let result = if winner.is_null() {
        "1/2-1/2"
    } else {
        match winner.as_str()? {
            "white" => "1-0",
            "black" => "0-1",
            _ => return None,
        }
    };
    Some(ExplorerGame {
        id: id.to_owned(),
        uci: value["uci"].as_str()?.to_owned(),
        white: player(&value["white"])?,
        black: player(&value["black"])?,
        result,
        date: value["month"].as_str().map_or_else(
            || {
                value["year"]
                    .as_u64()
                    .map_or_default(|year| year.to_string())
            },
            str::to_owned,
        ),
        event: ["event", "site", "round", "speed"]
            .iter()
            .filter_map(|field| value[*field].as_str())
            .filter(|text| !matches!(*text, "" | "?"))
            .collect::<Vec<_>>()
            .join(" · "),
        recent,
    })
}

/// The position totals include moves outside the requested limit.
#[derive(Debug, Eq, PartialEq)]
pub struct ExplorerResult {
    /// Outcomes of games reaching this position.
    pub stats: ExplorerStats,
    /// Continuations in database order.
    pub moves: Vec<ExplorerMove>,
    /// A bounded sample, unique by game ID.
    pub games: Vec<ExplorerGame>,
}

/// Request aggregate statistics and sample headers, using the connected account's grant.
pub fn lookup_explorer(
    filters: ExplorerFilters,
    fen: &str,
    token: &str,
) -> Result<ExplorerResult, FetchError> {
    let bytes = request(
        Endpoint::Explorer(filters, fen, token),
        "application/json",
        Some(REQUEST_TIMEOUT),
        read_response,
    )?;
    parse(&bytes, filters.source).ok_or(FetchError::Unavailable)
}

/// A public ID with no private player suffix or URL components.
#[derive(Debug, PartialEq, Eq)]
pub struct ExplorerGameId(String);

impl std::str::FromStr for ExplorerGameId {
    type Err = FetchError;

    fn from_str(id: &str) -> Result<Self, Self::Err> {
        if super::valid_id(id) {
            Ok(Self(id.to_owned()))
        } else {
            Err(FetchError::InvalidLink)
        }
    }
}

impl AsRef<str> for ExplorerGameId {
    fn as_ref(&self) -> &str {
        &self.0
    }
}

/// Fetch only the requested game. Online exports are public and receive no grant.
pub fn fetch_explorer_game(
    source: ExplorerSource,
    id: &ExplorerGameId,
    token: &str,
) -> Result<zobrist_core::game::Game, FetchError> {
    let id = id.as_ref();
    let path = format!("/game/export/{id}");
    let endpoint = match source {
        ExplorerSource::Masters => Endpoint::MasterGame(id, token),
        ExplorerSource::Online => Endpoint::Export(&path),
    };
    let bytes = request(
        endpoint,
        "application/x-chess-pgn",
        Some(REQUEST_TIMEOUT),
        read_response,
    )?;
    super::parse_export(&bytes)
}

fn parse(bytes: &[u8], source: ExplorerSource) -> Option<ExplorerResult> {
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
    let top = if source == ExplorerSource::Masters {
        MASTER_LIMIT
    } else {
        ONLINE_LIMIT
    };
    let recent = if source == ExplorerSource::Online {
        ONLINE_LIMIT
    } else {
        0
    };
    let mut games = Vec::new();
    for (field, limit) in [("topGames", top), ("recentGames", recent)] {
        let Some(rows) = value[field].as_array() else {
            continue;
        };
        for row in rows.iter().take(limit) {
            if let Some(game) = sample(row, field == "recentGames")
                && !games.iter().any(|entry: &ExplorerGame| entry.id == game.id)
            {
                games.push(game);
            }
        }
    }
    Some(ExplorerResult {
        stats,
        moves,
        games,
    })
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
                "https://explorer.lichess.org/masters?fen=test+fen&moves=12&topGames=15",
            ),
            (
                ExplorerSource::Online,
                "https://explorer.lichess.org/lichess?fen=test+fen&moves=12&topGames=4&recentGames=4",
            ),
        ] {
            let request = ExplorerFilters::new(source, None, None, None, None)
                .unwrap()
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
    fn filters_scope_the_provider_request() {
        let client = Client::new();
        let build = |source, speed: Option<&str>, rating: Option<u16>| {
            let speeds = speed.map(|name| vec![name.to_owned()]);
            let ratings = rating.map(|group| vec![group]);
            ExplorerFilters::new(
                source,
                Some(2018),
                Some(2022),
                speeds.as_deref(),
                ratings.as_deref(),
            )
        };
        let request = build(ExplorerSource::Online, Some("rapid"), Some(2200))
            .unwrap()
            .request(&client, "https://explorer.lichess.org", "fen", "fixture")
            .unwrap()
            .build()
            .unwrap();
        assert_eq!(
            request.url().query(),
            Some(
                "fen=fen&moves=12&topGames=4&recentGames=4&since=2018&until=2022&speeds=rapid&ratings=2200"
            )
        );
        let masters = build(ExplorerSource::Masters, None, None)
            .unwrap()
            .request(&client, "https://explorer.lichess.org", "fen", "fixture")
            .unwrap()
            .build()
            .unwrap();
        assert_eq!(
            masters.url().query(),
            Some("fen=fen&moves=12&topGames=15&since=2018&until=2022")
        );
        assert!(build(ExplorerSource::Masters, Some("rapid"), Some(2200)).is_none());
        assert!(build(ExplorerSource::Online, Some("blitz&other=1"), None).is_none());
        assert!(build(ExplorerSource::Online, None, Some(2300)).is_none());
        assert!(
            ExplorerFilters::new(ExplorerSource::Online, Some(2023), Some(2022), None, None)
                .is_none()
        );
    }

    #[test]
    fn online_months_and_groups_travel_in_one_request() {
        let request = ExplorerFilters::new(
            ExplorerSource::Online,
            Some(2021),
            Some(2023),
            Some(&["rapid".to_owned(), "blitz".to_owned()]),
            Some(&[2500, 0, 2200]),
        )
        .unwrap()
        .with_months(Some(9), Some(2))
        .unwrap()
        .request(
            &Client::new(),
            "https://explorer.lichess.org",
            "fen",
            "fixture",
        )
        .unwrap()
        .build()
        .unwrap();
        assert_eq!(
            request.url().query(),
            Some(
                "fen=fen&moves=12&topGames=4&recentGames=4&since=2021-09&until=2023-02&speeds=blitz%2Crapid&ratings=0%2C2200%2C2500"
            )
        );
    }

    #[test]
    fn samples_are_bounded_and_distinct_and_keep_the_reported_move() {
        let mut reply = serde_json::json!({"white":35,"black":30,"draws":20,"moves":[]});
        let example = |index| {
            serde_json::json!({
              "id":format!("Abcd{index:04}"), "uci":"d2d4","white":{"name":"Ada","rating":2300},
              "black":{"name":"Ben"},"winner":null,"year":2024,"month":null,"event":"Open","round":"4"
            })
        };
        reply["topGames"] = serde_json::json!((0..17).map(example).collect::<Vec<_>>());
        reply["recentGames"] =
            serde_json::json!([example(3), example(4), example(5), example(6), example(7)]);
        reply["recentGames"][1]["id"] = serde_json::json!("../other");
        reply["recentGames"][2]["month"] = serde_json::json!("2024-07");
        let bytes = serde_json::to_vec(&reply).unwrap();
        let masters = parse(&bytes, ExplorerSource::Masters).unwrap();
        assert_eq!(masters.games.len(), 15);
        assert_eq!(
            masters.games[0],
            ExplorerGame {
                id: "Abcd0000".to_owned(),
                uci: "d2d4".to_owned(),
                white: "Ada (2300)".to_owned(),
                black: "Ben".to_owned(),
                result: "1/2-1/2",
                date: "2024".to_owned(),
                event: "Open · 4".to_owned(),
                recent: false
            }
        );
        let online = parse(&bytes, ExplorerSource::Online).unwrap();
        assert_eq!(online.games.len(), 6);
        assert_eq!(online.games[4].id, "Abcd0005");
        assert!(online.games[4].recent);
        assert_eq!(online.games[4].date, "2024-07");
        assert_eq!(online.stats.white, 35);
        assert_eq!(
            "../other".parse::<ExplorerGameId>().unwrap_err(),
            FetchError::InvalidLink
        );
    }

    #[test]
    fn large_totals_include_games_outside_the_move_list() {
        let result = parse(
            br#"{"white":5200000000,"draws":400000000,"black":4600000000,
            "moves":[{"uci":"e2e4","san":"e4","white":987,"draws":654,"black":321}],
            "topGames":[],"recentGames":[]}"#,
            ExplorerSource::Online,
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
            parse(
                br#"{"white":0,"draws":0,"black":0,"moves":[]}"#,
                ExplorerSource::Masters
            )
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
            assert_eq!(parse(text.as_bytes(), ExplorerSource::Masters), None);
        }
    }
}
