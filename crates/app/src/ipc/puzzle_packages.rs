//! The packages of ready-made puzzles, which a signed-in player downloads from the server of the
//! account and solves without a connection.

use std::fs::{self, File};
use std::io::{self, ErrorKind, Read};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Mutex, PoisonError};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use zobrist_board::{PackageReader, PuzzleDownload, PuzzlePackage, PuzzlePackageRequest};
use zobrist_core::editor::{GameEditor, Place};
use zobrist_core::pgn;
use zobrist_store::PendingWrite;

use super::cloud::CloudRefusal;
use super::database_collection::puzzles::{PuzzleStandings, record};
use super::database_collection::training::now;
use super::engine_catalog::verified_copy;
use super::file_collection::{lock_collection, publish_collection, read_list};
use super::game_file::GameSource;
use super::long_tasks::RunningWrite;
use super::workos::ZobristAccount;
use super::{OpenGame, OpenGameAnswer, Response, SharedGames};

const FOLDER: &str = "puzzle-packages";
const LIST: &str = "packages.json";
const LOCK: &str = "puzzle-packages.lock";
/// The way in which the puzzles are written in a package.
const FORMAT: u64 = 1;
/// The list of today has 67 packages in 12 KB.
const LIST_BYTES: u64 = 1024 * 1024;
const DAMAGED: &str = "The package arrived damaged. Download it again.";

/// The package that the player solves and how far a download is.
#[derive(Default)]
pub struct PuzzlePackages {
    opened: Mutex<Option<(String, PackageReader)>>,
    received: AtomicU32,
}

/// A package as the server lists it.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Offer {
    id: String,
    min_rating: u16,
    max_rating: Option<u16>,
    part: u16,
    puzzles: u32,
    bytes: u32,
    /// Also the name of the file.
    sha256: String,
}

/// What the server says about its packages.
enum Offered {
    Packages(Vec<Offer>),
    /// It has none, or does not answer now.
    Nothing,
    SignIn,
}

/// The folder with the downloads and the list that explains them.
struct Folder(PathBuf);

impl Offer {
    /// Nothing for a package that a newer app can read, or whose name is no hash.
    fn read(listed: Value) -> Option<Self> {
        let readable = listed.get("formatVersion")?.as_u64()? == FORMAT;
        let offer: Self = serde_json::from_value(listed).ok()?;
        let digits = offer.sha256.bytes();
        let hash = digits.len() == 64 && digits.into_iter().all(|digit| digit.is_ascii_hexdigit());
        (readable && hash).then_some(offer)
    }
}

/// The packages in the answer of the server.
fn read_offers(answer: &[u8]) -> Option<Vec<Offer>> {
    #[derive(Deserialize)]
    struct List {
        packages: Vec<Value>,
    }
    let list: List = serde_json::from_slice(answer).ok()?;
    Some(list.packages.into_iter().filter_map(Offer::read).collect())
}

impl Folder {
    fn file(&self, offer: &Offer) -> PathBuf {
        self.0.join(&offer.sha256)
    }

    fn has(&self, offer: &Offer) -> bool {
        self.file(offer).is_file()
    }

    fn listed(&self) -> io::Result<Vec<Offer>> {
        read_list(
            &self.0.join(LIST),
            "the list of your puzzle packages",
            "Move the file aside. Zobrist gets a new list once you are signed in.",
            |bytes| Ok(serde_json::from_slice(bytes)?),
        )
    }

    fn find(&self, id: &str) -> io::Result<Offer> {
        self.listed()?
            .into_iter()
            .find(|offer| offer.id == id)
            .ok_or_else(|| io::Error::other("This package is no longer offered."))
    }

    /// Takes over a new list. A download stays as it is until the player deletes it, also when the
    /// server has a newer version or no longer has it.
    fn update(&self, offered: Vec<Offer>) -> io::Result<()> {
        fs::create_dir_all(&self.0)?;
        let _lock = lock_collection(&self.0, LOCK)?;
        let earlier = self.listed()?;
        let mut downloaded: Vec<_> = earlier
            .iter()
            .filter(|offer| self.has(offer))
            .cloned()
            .collect();
        let mut list: Vec<_> = offered
            .into_iter()
            .map(
                |offer| match downloaded.iter().position(|own| own.id == offer.id) {
                    Some(own) => downloaded.remove(own),
                    None => offer,
                },
            )
            .collect();
        list.extend(downloaded);
        list.sort_by_key(|offer| (offer.min_rating, offer.part));
        if list != earlier {
            publish_collection(&self.0.join(LIST), &list)?;
        }
        Ok(())
    }

    fn answer(&self, offered: Offered) -> io::Result<Response> {
        let mut sign_in = false;
        let mut offers = true;
        match offered {
            Offered::Packages(list) => self.update(list)?,
            Offered::Nothing => offers = false,
            Offered::SignIn => {
                offers = false;
                sign_in = true;
            }
        }
        let packages: Vec<_> = self
            .listed()?
            .into_iter()
            .map(|offer| {
                let downloaded = self.has(&offer);
                PuzzlePackage {
                    id: offer.id,
                    min_rating: offer.min_rating,
                    max_rating: offer.max_rating,
                    part: offer.part,
                    puzzles: offer.puzzles,
                    bytes: offer.bytes,
                    downloaded,
                }
            })
            .filter(|package| offers || package.downloaded)
            .collect();
        Ok(Response::ListPuzzlePackages {
            packages: (!packages.is_empty()).then_some(packages),
            sign_in,
        })
    }

    /// Stores a package only if it has the listed size and content. Answers false after a
    /// cancellation, which leaves nothing behind.
    fn download(
        &self,
        id: &str,
        task: &PendingWrite,
        received: &AtomicU32,
        fetch: impl FnOnce(&Offer, &mut dyn FnMut(&mut dyn Read) -> io::Result<()>) -> io::Result<()>,
    ) -> io::Result<bool> {
        received.store(0, Ordering::Relaxed);
        let offer = self.find(id)?;
        let part = self.0.join(format!("{}.part", offer.sha256));
        let result = fetch(&offer, &mut |input| {
            let mut file = File::create(&part)?;
            let progress = Some((task, received));
            verified_copy(input, &mut file, offer.bytes, &offer.sha256, progress)?;
            file.sync_all()
        })
        .and_then(|()| task.begin_publication())
        .and_then(|()| fs::rename(&part, self.file(&offer)));
        if result.is_err() {
            drop(fs::remove_file(&part));
            // A network failure can also be an interruption, so ask the task itself.
            if task.check().is_err() {
                return Ok(false);
            }
        }
        result.map(|()| true)
    }

    /// Reads a download again to its end, because a file can be damaged on the disk.
    fn open(&self, offer: &Offer) -> io::Result<PackageReader> {
        let path = self.file(offer);
        let mut bytes = Vec::new();
        let whole = File::open(&path)
            .and_then(|file| verified_copy(file, &mut bytes, offer.bytes, &offer.sha256, None));
        if whole.is_err() {
            drop(fs::remove_file(path));
            return Err(io::Error::other(
                "This package is no longer complete. Download it again.",
            ));
        }
        PackageReader::new(bytes).map_err(io::Error::other)
    }
}

/// Asks the server of the account for its packages.
fn offered(account: &ZobristAccount) -> Offered {
    let access = match account.cloud_access() {
        Ok(access) => access,
        Err(CloudRefusal::SignedOut) => return Offered::SignIn,
        Err(_) => return Offered::Nothing,
    };
    match access.send("GET", &["api", "puzzles", "packages"], None, LIST_BYTES) {
        Ok((200, answer)) => read_offers(&answer).map_or(Offered::Nothing, Offered::Packages),
        Ok((401, _)) => {
            access.refused_by(account);
            Offered::SignIn
        }
        _ => Offered::Nothing,
    }
}

fn fetch(
    account: &ZobristAccount,
    offer: &Offer,
    consume: &mut dyn FnMut(&mut dyn Read) -> io::Result<()>,
) -> io::Result<()> {
    let sign_in = || io::Error::other("Sign in to your Zobrist account on User first.");
    let offline =
        || io::Error::other("Could not download the puzzles. Check your connection and try again.");
    let access = account.cloud_access().map_err(|_| sign_in())?;
    let (status, mut body) = access
        .download(&["api", "puzzles", "packages", &offer.sha256])
        .map_err(|_| offline())?;
    match status {
        200 => consume(&mut body).map_err(|error| {
            if error.kind() == ErrorKind::InvalidData {
                io::Error::other(DAMAGED)
            } else if error.kind() == ErrorKind::StorageFull {
                io::Error::other("The disk is full. Free some space and try again.")
            } else {
                offline()
            }
        }),
        401 => {
            access.refused_by(account);
            Err(sign_in())
        }
        404 => Err(io::Error::other(
            "This package is no longer offered. Open Tactics again for the new list.",
        )),
        429 => Err(io::Error::other(
            "You have downloaded a lot today. Try again later.",
        )),
        _ => Err(offline()),
    }
}

impl PuzzlePackages {
    fn read<T>(
        &self,
        folder: &Folder,
        id: &str,
        work: impl FnOnce(&mut PackageReader) -> Result<T, String>,
    ) -> io::Result<T> {
        let offer = folder.find(id)?;
        let mut opened = self.opened.lock().unwrap_or_else(PoisonError::into_inner);
        let reader = match opened.take() {
            Some((sha256, reader)) if sha256 == offer.sha256 && folder.has(&offer) => reader,
            _ => folder.open(&offer)?,
        };
        let (_, reader) = opened.insert((offer.sha256, reader));
        work(reader).map_err(io::Error::other)
    }

    /// Answers the page Tactics about the packages in this folder of the app.
    pub(crate) fn answer(
        &self,
        request: PuzzlePackageRequest,
        directory: &Path,
        account: &ZobristAccount,
        games: &SharedGames,
        write: Option<&RunningWrite>,
    ) -> io::Result<Response> {
        let folder = Folder(directory.join(FOLDER));
        Ok(match request {
            PuzzlePackageRequest::ListPuzzlePackages => folder.answer(offered(account))?,
            PuzzlePackageRequest::DownloadPuzzlePackage { id } => {
                let task = write.ok_or(ErrorKind::InvalidInput)?.permission();
                let downloaded = folder.download(&id, task, &self.received, |offer, consume| {
                    fetch(account, offer, consume)
                })?;
                Response::DownloadPuzzlePackage { downloaded }
            }
            PuzzlePackageRequest::PollPuzzleDownload => Response::PollPuzzleDownload {
                download: games.puzzle_download().map(|(id, _)| PuzzleDownload {
                    id,
                    received: self.received.load(Ordering::Relaxed),
                }),
            },
            PuzzlePackageRequest::CancelPuzzleDownload => {
                if let Some((_, task)) = games.puzzle_download() {
                    task.abandon();
                }
                Response::CancelPuzzleDownload
            }
            PuzzlePackageRequest::RemovePuzzlePackage { id } => {
                let file = folder.file(&folder.find(&id)?);
                match fs::remove_file(file) {
                    Err(error) if error.kind() != ErrorKind::NotFound => return Err(error),
                    _ => Response::RemovePuzzlePackage,
                }
            }
            PuzzlePackageRequest::OpenPuzzlePackage { id } => Response::OpenPuzzlePackage {
                starts: self.read(&folder, &id, |reader| Ok(reader.starts().to_vec()))?,
            },
            PuzzlePackageRequest::ListPackagePuzzles { id, from, all } => {
                let results = PuzzleStandings::read(directory)?;
                let now = now()?;
                let listed = self.read(&folder, &id, |reader| {
                    reader.list(from, all, now, |position, lichess| {
                        results.of(position, lichess)
                    })
                })?;
                Response::ListPackagePuzzles {
                    puzzles: listed.puzzles,
                    known: listed.known,
                    due: listed.due,
                    next: listed.next,
                }
            }
            PuzzlePackageRequest::AnswerPackagePuzzle(question) => {
                let now = now()?;
                let id = question.id.clone();
                let (answer, first_try) =
                    self.read(&folder, &id, |reader| reader.answer(question, now))?;
                if let Some(first_try) = first_try {
                    record(directory, first_try)?;
                }
                Response::AnswerPackagePuzzle { answer }
            }
            PuzzlePackageRequest::OpenPackagePuzzle { id, number } => {
                let text =
                    self.read(&folder, &id, |reader| reader.pgn(number).map(str::to_owned))?;
                let unreadable = || io::Error::other("Zobrist could not open this puzzle.");
                let game = pgn::read_single_game(text.as_bytes()).ok_or_else(unreadable)?;
                let source = GameSource::copy_of(&game);
                let mut editor = GameEditor::new(game);
                // The board starts where the player looks for the move.
                editor.go_to(Place(vec![0])).map_err(|_| unreadable())?;
                let open = OpenGame::new(editor, source);
                let picture = Box::new(open.picture());
                Response::OpenPackagePuzzle {
                    answer: OpenGameAnswer::Game {
                        game: games.games.blocking_lock().insert(open),
                        picture,
                    },
                }
            }
        })
    }
}

#[cfg(test)]
mod tests {
    use ruzstd::encoding::{CompressionLevel, compress_to_vec};
    use serde_json::json;
    use sha2::{Digest as _, Sha256};

    use super::*;

    /// White takes the back rank in two moves, after a move of Black.
    fn package(ids: &[&str]) -> Vec<u8> {
        let puzzles: Vec<_> = ids
            .iter()
            .map(|id| {
                format!(
                    "[Event \"Lichess puzzle\"]\n[Site \"https://lichess.org/training/{id}\"]\n\
                     [Result \"*\"]\n[SetUp \"1\"]\n[FEN \"6k1/3r1ppp/8/8/8/8/r4PPP/1R4K1 b - - 0 29\"]\n\
                     [PuzzleRating \"1866\"]\n[PuzzleDeviation \"76\"]\n\n\
                     29... Raa7 30. Rb8+ Rd8 31. Rxd8# *\n\n"
                )
            })
            .collect();
        compress_to_vec(puzzles.concat().as_bytes(), CompressionLevel::Fastest)
    }

    fn offer(id: &str, bytes: &[u8]) -> Value {
        json!({
            "id":id,"formatVersion":1,"minRating":1800,"maxRating":1999,"part":1,"puzzles":2,
            "bytes":bytes.len(),"sha256":hex::encode(Sha256::digest(bytes)),"url":"/elsewhere"
        })
    }

    struct Player {
        directory: tempfile::TempDir,
        packages: PuzzlePackages,
        games: SharedGames,
    }

    impl Player {
        fn new() -> io::Result<Self> {
            Ok(Self {
                directory: tempfile::tempdir()?,
                packages: PuzzlePackages::default(),
                games: SharedGames::default(),
            })
        }

        fn folder(&self) -> Folder {
            Folder(self.directory.path().join(FOLDER))
        }

        /// What the page gets for this list of the server.
        fn list(&self, packages: &[Value]) -> io::Result<Value> {
            let list = json!({"source":"Lichess","packages":packages}).to_string();
            let offered = read_offers(list.as_bytes()).map(Offered::Packages);
            let answer = self.folder().answer(offered.unwrap_or(Offered::Nothing))?;
            Ok(serde_json::to_value(answer)?)
        }

        fn download(&self, id: &str, bytes: &[u8]) -> io::Result<bool> {
            let received = &self.packages.received;
            self.folder()
                .download(id, &PendingWrite::default(), received, |_, consume| {
                    consume(&mut &*bytes)
                })
        }

        fn ask(&self, request: Value) -> io::Result<Value> {
            let answer = self.packages.answer(
                serde_json::from_value(request)?,
                self.directory.path(),
                &ZobristAccount::disabled(),
                &self.games,
                None,
            )?;
            Ok(serde_json::to_value(answer)?)
        }

        fn files(&self) -> io::Result<Vec<String>> {
            let mut names = fs::read_dir(self.folder().0)?
                .map(|entry| Ok(entry?.file_name().to_string_lossy().into_owned()))
                .collect::<io::Result<Vec<_>>>()?;
            names.sort();
            names.retain(|name| name != LOCK);
            Ok(names)
        }
    }

    #[test]
    fn the_list_leaves_out_what_this_app_cannot_read_and_shows_downloads_offline() -> io::Result<()>
    {
        let player = Player::new()?;
        let bytes = package(&["p1", "p2"]);
        let mut newer = offer("newer", b"newer");
        newer["formatVersion"] = 2.into();
        let mut outside = offer("outside", b"outside");
        outside["sha256"] = "../../accounts.json".into();
        let shown = |downloaded: bool| {
            json!([{
                "id":"a","minRating":1800,"maxRating":1999,"part":1,"puzzles":2,
                "bytes":bytes.len(),"downloaded":downloaded
            }])
        };
        let list = player.list(&[offer("a", &bytes), newer, outside])?;
        assert_eq!(list["packages"], shown(false));
        // Without a connection only what is on this device can be used.
        let offline = json!({"type":"ListPuzzlePackages"});
        assert_eq!(player.ask(offline.clone())?["packages"], Value::Null);
        assert!(player.download("a", &bytes)?);
        assert_eq!(player.ask(offline)?["packages"], shown(true));
        assert_eq!(player.list(&[])?["packages"], shown(true));
        Ok(())
    }

    #[test]
    fn a_download_outlives_a_newer_version_until_the_player_deletes_it() -> io::Result<()> {
        let player = Player::new()?;
        let (earlier, newer) = (package(&["p1", "p2"]), package(&["p1", "p2", "p3"]));
        player.list(&[offer("a", &earlier)])?;
        player.download("a", &earlier)?;
        let list = player.list(&[offer("a", &newer)])?;
        assert_eq!(list["packages"][0]["bytes"], earlier.len());
        assert_eq!(list["packages"][0]["downloaded"], true);
        player.ask(json!({"type":"RemovePuzzlePackage","id":"a"}))?;
        let list = player.list(&[offer("a", &newer)])?;
        assert_eq!(list["packages"][0]["bytes"], newer.len());
        assert_eq!(list["packages"][0]["downloaded"], false);
        assert_eq!(player.files()?, [LIST]);
        Ok(())
    }

    #[test]
    fn a_damaged_file_is_neither_stored_nor_opened() -> io::Result<()> {
        let player = Player::new()?;
        let bytes = package(&["p1", "p2"]);
        player.list(&[offer("a", &bytes)])?;
        let mut damaged = bytes.clone();
        damaged[20] ^= 1;
        for arrived in [&damaged[..], &bytes[1..], b""] {
            let error = player.download("a", arrived).unwrap_err();
            assert_eq!(error.kind(), ErrorKind::InvalidData);
            assert_eq!(player.files()?, [LIST]);
        }
        assert!(player.download("a", &bytes)?);
        let file = player.folder().file(&player.folder().find("a")?);
        fs::write(&file, damaged)?;
        let open = json!({"type":"OpenPuzzlePackage","id":"a"});
        assert_eq!(
            player.ask(open).unwrap_err().to_string(),
            "This package is no longer complete. Download it again."
        );
        assert_eq!(player.files()?, [LIST]);
        Ok(())
    }

    #[test]
    fn a_cancelled_download_leaves_nothing() -> io::Result<()> {
        let player = Player::new()?;
        let bytes = package(&["p1", "p2"]);
        player.list(&[offer("a", &bytes)])?;
        let task = PendingWrite::default();
        let received = &player.packages.received;
        let stored = player
            .folder()
            .download("a", &task, received, |_, consume| {
                task.abandon();
                consume(&mut &*bytes)
            })?;
        assert!(!stored);
        assert_eq!(player.files()?, [LIST]);
        Ok(())
    }

    #[test]
    fn a_solved_puzzle_is_saved_with_its_name_and_stays_away() -> io::Result<()> {
        let player = Player::new()?;
        let bytes = package(&["p1", "p2"]);
        player.list(&[offer("a", &bytes)])?;
        player.download("a", &bytes)?;
        let starts = player.ask(json!({"type":"OpenPuzzlePackage","id":"a"}))?;
        assert_eq!(starts["starts"], json!([{"rating":1866,"number":1}]));

        let check = json!({"from":"b1","to":"b8","promotion":null});
        let mate = json!({"from":"b8","to":"d8","promotion":null});
        let answer = player.ask(json!({
            "type":"AnswerPackagePuzzle","id":"a","number":2,
            "found":[check],"played":mate,"missed":false
        }))?;
        assert_eq!(answer["answer"]["solution"], "30. Rb8+ Rd8 31. Rxd8#");
        let results = fs::read(player.directory.path().join("puzzle-training.json"))?;
        let results: Value = serde_json::from_slice(&results)?;
        let saved = &results["6k1/r2r1ppp/8/8/8/8/5PPP/1R4K1 w - -"][0];
        assert_eq!(saved["solved"], true);
        assert_eq!(
            saved["lichess"],
            json!({"id":"p2","rating":1866,"deviation":76})
        );

        let left = |all: bool| {
            player.ask(json!({"type":"ListPackagePuzzles","id":"a","from":1,"all":all}))
        };
        // The other puzzle has the same position under another name.
        let puzzles = left(false)?;
        assert_eq!(puzzles["puzzles"].as_array().map(Vec::len), Some(1));
        assert_eq!(puzzles["puzzles"][0]["number"], 1);
        assert_eq!(puzzles["puzzles"][0]["last"], Value::Null);
        assert_eq!(puzzles["known"], 1);
        assert_eq!(left(true)?["puzzles"][1]["last"], "Solved");
        Ok(())
    }

    #[test]
    fn a_puzzle_opens_on_a_board_where_the_player_looks_for_the_move() -> io::Result<()> {
        let player = Player::new()?;
        let bytes = package(&["p1"]);
        player.list(&[offer("a", &bytes)])?;
        player.download("a", &bytes)?;
        let opened = player.ask(json!({"type":"OpenPackagePuzzle","id":"a","number":1}))?;
        assert_eq!(
            opened["answer"]["picture"]["fen"],
            "6k1/r2r1ppp/8/8/8/8/5PPP/1R4K1 w - - 1 30"
        );
        Ok(())
    }
}
