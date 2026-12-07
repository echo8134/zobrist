//! Exercise the sign-in against a local provider with the fixture build.
#![cfg(feature = "fixture")]

use std::io::{self, BufRead as _, BufReader, Read as _, Write as _};
use std::net::{TcpListener, TcpStream};
use std::process::Command;
use std::time::Duration;

use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use reqwest::{Url, blocking::Client};
use sha2::{Digest as _, Sha256};
use zobrist_online::{LichessSignIn, revoke_grant};

const CLIENT_ID: &str = "test.chess";
const CHILD: &str = "ZOBRIST_SIGN_IN_TEST_CHILD";

#[test]
fn exchanges_the_browser_code_identifies_the_player_and_withdraws_the_grant()
-> Result<(), Box<dyn std::error::Error>> {
    if std::env::var_os(CHILD).is_some() {
        let attempt = LichessSignIn::listen(CLIENT_ID)?;
        let url = attempt.browser_address().unwrap();
        let browser = std::thread::spawn(move || {
            Client::builder()
                .no_proxy()
                .build()
                .unwrap()
                .get(url)
                .send()
                .unwrap()
                .text()
                .unwrap()
        });
        let mut stored = String::new();
        assert!(attempt.finish(Duration::from_secs(5), |account| {
            assert_eq!(account.id, "rookexample");
            assert_eq!(account.username, "RookExample");
            stored.clone_from(&account.token);
            Ok(())
        })?);
        assert!(matches!(stored.as_str(), "fixture-only-grant"));
        revoke_grant(&stored).unwrap();
        assert_eq!(
            browser.join().unwrap(),
            "Connected. You can close this tab."
        );
        return Ok(());
    }

    // Only the child uses the fixture port, so concurrent tests keep their own origin.
    let site = TcpListener::bind(("127.0.0.1", 0))?;
    let port = site.local_addr()?.port();
    let fixture = std::thread::spawn(move || serve(&site));
    let child = Command::new(std::env::current_exe()?)
        .env(CHILD, "1")
        .env("ZOBRIST_TEST_EXPORT_PORT", port.to_string())
        .status()?;
    drop(TcpStream::connect(("127.0.0.1", port))?);
    fixture.join().unwrap()?;
    assert!(child.success());
    Ok(())
}

fn serve(site: &TcpListener) -> io::Result<()> {
    let mut redirect = String::new();
    let mut challenge = String::new();
    let mut received = Vec::new();
    for stream in site.incoming() {
        let mut stream = stream?;
        let mut reader = BufReader::new(&stream);
        let mut headers = Vec::new();
        for header in reader.by_ref().lines() {
            let header = header?;
            if header.is_empty() {
                break;
            }
            headers.push(header);
        }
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
            assert_eq!(fields.len(), 6);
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
            let mut form = vec![
                0;
                header("Content-Length")
                    .unwrap_or("")
                    .parse()
                    .map_err(io::Error::other)?
            ];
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
            r#"{"id":"rookexample","username":"RookExample"}"#
        };
        assert_eq!(header("User-Agent"), Some("zobrist"));
        received.push(first.clone());
        if first == "DELETE /api/token HTTP/1.1" {
            stream.write_all(b"HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n")?;
        } else {
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}",
                body.len()
            )?;
        }
    }
    assert_eq!(
        received,
        [
            "POST /api/token HTTP/1.1",
            "GET /api/account HTTP/1.1",
            "DELETE /api/token HTTP/1.1"
        ]
    );
    Ok(())
}
