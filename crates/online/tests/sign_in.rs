//! Exercise the sign-in against a local provider with the fixture build.
#![cfg(feature = "fixture")]

use std::io::{self, BufRead as _, BufReader, Read as _, Write as _};
use std::net::{TcpListener, TcpStream};
use std::process::Command;
use std::time::Duration;

use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use reqwest::{Url, blocking::Client};
use sha2::{Digest as _, Sha256};
use zobrist_online::{LichessSignIn, SignInOutcome, download_study, list_studies, revoke_grant};

const CLIENT_ID: &str = "test.chess";
const CHILD: &str = "ZOBRIST_SIGN_IN_TEST_CHILD";

type TestResult = Result<(), Box<dyn std::error::Error>>;
const GRANT_REQUESTS: &[&str] = &[
    "POST /api/token HTTP/1.1",
    "GET /api/account HTTP/1.1",
    "DELETE /api/token HTTP/1.1",
];

#[test]
fn lists_and_exports_private_studies_with_the_saved_grant() -> TestResult {
    with_site(
        &[r#"{"id":"a12Cd3E4","name":"Secret preparation"}"#],
        &[
            "GET /api/study/by/RookExample HTTP/1.1",
            "GET /api/study/a12Cd3E4.pgn?orientation=true HTTP/1.1",
        ],
        || {
            let studies = list_studies("RookExample", "fixture-only-grant")?;
            assert_eq!(studies.len(), 1);
            assert_eq!(studies[0].name, "Secret preparation");
            let bytes = download_study(&studies[0].id, "fixture-only-grant")?;
            assert_eq!(bytes, b"[Event \"Chapter 1\"]\n\n1. d4 *");
            Ok(())
        },
    )
}

#[test]
fn exchanges_the_browser_code_identifies_the_player_and_withdraws_the_grant() -> TestResult {
    with_site(
        &[r#"{"id":"rookexample","username":"RookExample"}"#],
        GRANT_REQUESTS,
        || {
            let attempt = LichessSignIn::listen(CLIENT_ID)?;
            let browser = authorize(attempt.browser_address().unwrap());
            let mut stored = String::new();
            assert_eq!(
                attempt.finish(Duration::from_secs(5), |account| {
                    assert_eq!(account.id, "rookexample");
                    assert_eq!(account.username, "RookExample");
                    assert!(account.study_read);
                    stored.clone_from(&account.token);
                    Ok(())
                })?,
                SignInOutcome::Connected
            );
            assert!(matches!(stored.as_str(), "fixture-only-grant"));
            revoke_grant(&stored).unwrap();
            assert_eq!(
                browser.join().unwrap()?,
                "Connected. You can close this tab."
            );
            Ok(())
        },
    )
}

#[test]
fn withdraws_the_grant_when_the_account_cannot_be_read() -> TestResult {
    with_site(
        &[
            "",
            r#"{"id":"rookexample"}"#,
            r#"{"username":"RookExample"}"#,
        ],
        GRANT_REQUESTS,
        || {
            let attempt = LichessSignIn::listen(CLIENT_ID)?;
            let browser = authorize(attempt.browser_address().unwrap());
            assert_eq!(
                attempt.finish(Duration::from_secs(5), |_| Err(io::Error::other(
                    "Unexpected account"
                )))?,
                SignInOutcome::NotConnected
            );
            assert_eq!(
                browser.join().unwrap()?,
                "Lichess did not connect the account."
            );
            Ok(())
        },
    )
}

#[test]
fn wrong_state_denial_and_cancel_while_waiting_send_no_request() -> TestResult {
    with_site(&[""], &[], || {
        let client = Client::builder().no_proxy().build()?;
        for cancel in [false, true] {
            let attempt = LichessSignIn::listen(CLIENT_ID)?;
            let url = attempt.browser_address().unwrap();
            let fields: std::collections::BTreeMap<_, _> = url.query_pairs().collect();
            let callback = &fields["redirect_uri"];
            let state = &fields["state"];
            let control = attempt.control();
            let worker = std::thread::spawn(move || {
                attempt.finish(Duration::from_secs(5), |_| {
                    Err(io::Error::other("Unexpected account"))
                })
            });
            let wrong = client
                .get(format!("{callback}?code=fixture-code&state=wrong"))
                .send()?;
            assert_eq!(wrong.status(), 400);
            assert_eq!(wrong.text()?, "Invalid callback.");
            if cancel {
                assert!(control.cancel());
            } else {
                let refusal = client
                    .get(format!("{callback}?error=access_denied&state={state}"))
                    .send()?;
                assert_eq!(refusal.text()?, "Lichess did not connect the account.");
            }
            assert_eq!(worker.join().unwrap()?, SignInOutcome::NotConnected);
            assert!(
                client
                    .get(format!("{callback}?code=late&state={state}"))
                    .send()
                    .unwrap_err()
                    .is_connect()
            );
        }
        Ok(())
    })
}

fn authorize(url: Url) -> std::thread::JoinHandle<reqwest::Result<String>> {
    std::thread::spawn(move || {
        Client::builder()
            .no_proxy()
            .build()?
            .get(url)
            .send()?
            .text()
    })
}

fn with_site(
    accounts: &[&'static str],
    expected: &'static [&'static str],
    exercise: fn() -> TestResult,
) -> TestResult {
    if std::env::var_os(CHILD).is_some() {
        return exercise();
    }
    // Only the child uses the fixture port, so concurrent tests keep their own origin.
    for &account in accounts {
        let site = TcpListener::bind(("127.0.0.1", 0))?;
        let port = site.local_addr()?.port();
        let fixture = std::thread::spawn(move || serve(&site, account, expected));
        let thread = std::thread::current();
        let test_name = thread
            .name()
            .ok_or_else(|| io::Error::other("Missing test name"))?;
        let child = Command::new(std::env::current_exe()?)
            .args(["--exact", test_name])
            .env(CHILD, "1")
            .env("ZOBRIST_TEST_EXPORT_PORT", port.to_string())
            .status()?;
        drop(TcpStream::connect(("127.0.0.1", port))?);
        fixture
            .join()
            .map_err(|_| io::Error::other("Fixture failed"))??;
        assert!(child.success());
    }
    Ok(())
}

fn serve(site: &TcpListener, account: &str, expected: &[&str]) -> io::Result<()> {
    let mut redirect = String::new();
    let mut challenge = String::new();
    let mut received = Vec::new();
    for stream in site.incoming() {
        let mut stream = stream?;
        let mut reader = BufReader::new(&stream);
        let headers = reader
            .by_ref()
            .lines()
            .take_while(|line| !matches!(line, Ok(value) if value.is_empty()))
            .collect::<io::Result<Vec<_>>>()?;
        let Some(first) = headers.first() else {
            break;
        };
        let header = |key: &str| {
            headers
                .iter()
                .filter_map(|line| line.split_once(": "))
                .find(|(name, _)| name.eq_ignore_ascii_case(key))
                .map(|(_, value)| value)
        };
        let body = if let Some(path) = first
            .strip_prefix("GET /oauth?")
            .and_then(|path| path.strip_suffix(" HTTP/1.1"))
        {
            let url =
                Url::parse(&format!("http://127.0.0.1/oauth?{path}")).map_err(io::Error::other)?;
            let fields: std::collections::BTreeMap<_, _> = url.query_pairs().collect();
            assert_eq!(fields["client_id"], CLIENT_ID);
            assert_eq!(fields["code_challenge_method"], "S256");
            assert_eq!(fields["response_type"], "code");
            assert_eq!(fields["scope"], "study:read");
            assert_eq!(fields.len(), 7);
            redirect = fields["redirect_uri"].to_string();
            challenge = fields["code_challenge"].to_string();
            write!(
                stream,
                "HTTP/1.1 302 Found\r\nLocation: {redirect}?code=fixture-code&state={}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
                fields["state"]
            )?;
            continue;
        } else if first == "POST /api/token HTTP/1.1" {
            assert_eq!(
                header("Content-Type"),
                Some("application/x-www-form-urlencoded")
            );
            assert_eq!(header("Authorization"), None);
            let length = header("Content-Length")
                .unwrap_or("")
                .parse()
                .map_err(io::Error::other)?;
            let mut form = vec![0; length];
            reader.read_exact(&mut form)?;
            let form = std::str::from_utf8(&form).map_err(io::Error::other)?;
            let url = Url::parse(&format!("http://127.0.0.1/?{form}")).map_err(io::Error::other)?;
            let fields: std::collections::BTreeMap<_, _> = url.query_pairs().collect();
            assert_eq!(fields.len(), 5);
            assert_eq!(fields["grant_type"], "authorization_code");
            assert_eq!(fields["client_id"], CLIENT_ID);
            assert_eq!(fields["redirect_uri"], redirect);
            assert_eq!(fields["code"], "fixture-code");
            assert_eq!(
                URL_SAFE_NO_PAD.encode(Sha256::digest(fields["code_verifier"].as_bytes())),
                challenge
            );
            r#"{"access_token":"fixture-only-grant"}"#
        } else {
            assert!(matches!(
                header("Authorization"),
                Some("Bearer fixture-only-grant")
            ));
            if first == "GET /api/study/a12Cd3E4.pgn?orientation=true HTTP/1.1" {
                assert_eq!(header("Accept"), Some("application/x-chess-pgn"));
                "[Event \"Chapter 1\"]\n\n1. d4 *"
            } else {
                if first == "GET /api/study/by/RookExample HTTP/1.1" {
                    assert_eq!(header("Accept"), Some("application/x-ndjson"));
                }
                account
            }
        };
        assert_eq!(header("User-Agent"), Some("zobrist"));
        received.push(first.clone());
        if first == "DELETE /api/token HTTP/1.1" {
            stream.write_all(b"HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n")?;
        } else if first == "GET /api/account HTTP/1.1" && body.is_empty() {
            stream.write_all(
                b"HTTP/1.1 503 Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
            )?;
        } else {
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}",
                body.len()
            )?;
        }
    }
    assert_eq!(received, expected);
    Ok(())
}
