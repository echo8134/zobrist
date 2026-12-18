//! Personal library labels, saved game filters and nondestructive collection operations.
use std::collections::BTreeMap;
use std::io;
use std::num::NonZeroU64;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use shakmaty::{Color, EnPassantMode, Position, fen::Fen};
use ts_rs::TS;
use zobrist_store::{PendingWrite, compose_collection};

use super::{
    CatalogEdit, DatabaseGameQuery, Response, RunningWrite, database_error, file_name,
    lock_collection, open_database, paths, publish_collection, read_list,
};

#[derive(Debug, PartialEq, Eq, Deserialize, Serialize, TS)]
enum CollectionRole {
    General,
    MyGames,
    WhiteRepertoire,
    BlackRepertoire,
    Reference,
    Correspondence,
    Training,
}

#[derive(Debug, PartialEq, Eq, Deserialize, Serialize, TS)]
struct SavedSearch {
    name: String,
    query: DatabaseGameQuery,
}

/// The user's personal view of a collection. The database file stays unchanged.
#[derive(Debug, PartialEq, Eq, Deserialize, Serialize, TS)]
pub struct CollectionCard {
    title: String,
    role: CollectionRole,
    favorite: bool,
    searches: Vec<SavedSearch>,
}

type Cards = BTreeMap<PathBuf, CollectionCard>;

pub(in crate::ipc) fn read(directory: &Path) -> io::Result<Cards> {
    read_list(
        &directory.join("library.json"),
        "collection labels and filters",
        "Keep the original file and restore your collection settings from a backup.",
        |bytes| Ok(serde_json::from_slice(bytes)?),
    )
}

pub(super) fn list(directory: &Path) -> io::Result<Response> {
    Ok(Response::LibraryCards {
        cards: read(directory)?,
    })
}

pub(super) fn save(
    directory: &Path,
    path: PathBuf,
    mut card: CollectionCard,
) -> io::Result<Response> {
    file_name(&path)?;
    let title = std::mem::take(&mut card.title);
    title.trim().clone_into(&mut card.title);
    if card.title.len() > 512 || card.title.chars().any(char::is_control) {
        return Err(io::Error::other("Choose a shorter single-line title."));
    }
    let mut names = std::collections::BTreeSet::new();
    for search in &mut card.searches {
        let name = std::mem::take(&mut search.name);
        name.trim().clone_into(&mut search.name);
        if search.name.is_empty()
            || search.name.len() > 256
            || !names.insert(search.name.to_lowercase())
        {
            return Err(io::Error::other(
                "Give each saved search a different, nonempty name.",
            ));
        }
    }
    let _lock = lock_collection(directory, "databases.lock")?;
    if !paths(&directory.join("databases.json"))?.contains(&path) {
        return Err(io::Error::other(
            "This collection is no longer listed in Files.",
        ));
    }
    let mut cards = read(directory)?;
    cards.insert(path, card);
    publish_collection(&directory.join("library.json"), &cards)?;
    Ok(Response::SaveCollectionCard { cards })
}

/// One position on the main line, including the initial position at index zero.
#[derive(Debug, PartialEq, Eq, Serialize, TS)]
pub struct PreviewFrame {
    fen: String,
    label: String,
}

pub(super) fn preview(path: &Path, number: NonZeroU64) -> io::Result<Response> {
    let game = open_database(path)?
        .game(number)
        .map_err(database_error)?
        .ok_or_else(|| io::Error::other("This game is no longer available."))?;
    let mut frames = vec![PreviewFrame {
        fen: Fen::from_position(game.start_position(), EnPassantMode::Legal).to_string(),
        label: "Start".to_owned(),
    }];
    for step in game.steps().take(1024) {
        let before = step.position_before();
        let dots = if before.turn() == Color::White {
            "."
        } else {
            "..."
        };
        frames.push(PreviewFrame {
            fen: Fen::from_position(&step.position_after(), EnPassantMode::Legal).to_string(),
            label: format!("{}{dots} {}", before.fullmoves(), step.notation()),
        });
    }
    let truncated = game.counts().main_line_moves >= frames.len();
    Ok(Response::PreviewDatabaseGame { frames, truncated })
}

pub(super) fn compose(
    directory: &Path,
    sources: &[PathBuf],
    destination: PathBuf,
    backup: bool,
    write: Option<&RunningWrite>,
) -> io::Result<Response> {
    file_name(&destination)?;
    if !destination
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("zobrist"))
    {
        return Err(io::Error::other("Choose a new file ending in .zobrist."));
    }
    if backup && sources.len() != 1 {
        return Err(io::Error::other("Choose one collection to back up."));
    }
    let catalog = directory.join("databases.json");
    let registered = paths(&catalog)?;
    for source in sources {
        if !registered.contains(source) {
            return Err(io::Error::other(
                "A selected source is no longer listed in Files.",
            ));
        }
    }
    let standalone = PendingWrite::default();
    let task = write.map_or(&standalone, |write| write.permission().as_ref());
    let games = compose_collection(sources, &destination, task).map_err(|error| {
        if error.kind() == io::ErrorKind::AlreadyExists {
            io::Error::new(error.kind(), "That file already exists. Choose a new name.")
        } else {
            error
        }
    })?;
    let entries = if backup {
        None
    } else {
        Some(
            CatalogEdit::open(directory, &catalog)
                .and_then(|edit| edit.update(|paths| paths.insert(destination.clone())))
                .map_err(|error| {
                    io::Error::new(
                        error.kind(),
                        format!(
                            "Saved {}. Use “Open file…” to register the saved file. {error}",
                            destination.display()
                        ),
                    )
                })?,
        )
    };
    Ok(Response::ComposeDatabase {
        path: destination,
        games,
        entries,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ipc::DatabaseRequest;
    use serde_json::json;
    use std::{env, fs, process};

    #[test]
    fn library_actions_leave_originals_and_preview_separate_from_boards() -> io::Result<()> {
        let directory = env::temp_dir().join(format!("zobrist-library-{}", process::id()));
        fs::create_dir(&directory)?;
        let pgn = directory.join("sample.pgn");
        let path = directory.join("Example.zobrist");
        fs::write(
            &pgn,
            "[Event \"A\"]\n[White \"Lasker\"]\n[Black \"Capablanca\"]\n[Date \"1921.01.01\"]\n\n1. e4 e5 *\n\n[Event \"B\"]\n[White \"Capablanca\"]\n[Black \"Lasker\"]\n[Date \"1921.01.01\"]\n\n1. d4 *\n",
        )?;
        let ask = |request| -> io::Result<serde_json::Value> {
            let request: DatabaseRequest = serde_json::from_value(request)?;
            Ok(serde_json::to_value(request.apply(&directory, None)?)?)
        };
        ask(json!({"type":"ImportDatabase","source":pgn,"destination":path}))?;
        let bytes = fs::read(&path)?;
        let query = json!({"page":1,"sort":"Number","descending":false,"extra":{"white":"lasker","black":"CapAB","since":1921,"until":1921}});
        let card = json!({"title":"Havana","role":"Reference","favorite":true,"searches":[{"name":"Match","query":query}]});
        ask(json!({"type":"SaveCollectionCard","path":path,"card":card}))?;
        let cards = ask(json!({"type":"LibraryCards"}))?;
        let key = path.to_string_lossy();
        assert_eq!(cards["cards"][key.as_ref()]["title"], "Havana");
        let page = ask(
            json!({"type":"ListDatabaseGames","path":path,"query":cards["cards"][key.as_ref()]["searches"][0]["query"]}),
        )?;
        assert_eq!(page["total"], 1);
        assert_eq!(page["rows"][0]["white"], "Lasker");
        let preview = ask(json!({"type":"PreviewDatabaseGame","path":path,"number":1}))?;
        assert_eq!(preview["frames"][1]["label"], "1. e4");
        assert_eq!(preview["frames"][2]["label"], "1... e5");
        assert_eq!(preview["truncated"], false);
        assert!(ask(json!({"type":"PreviewDatabaseGame","path":path,"number":3})).is_err());
        let target = directory.join("copy.zobrist");
        let request =
            json!({"type":"ComposeDatabase","sources":[path],"destination":target,"backup":true});
        assert!(ask(request.clone())?["entries"].is_null());
        assert!(ask(request).is_err());
        assert_eq!(fs::read(&target)?, bytes);
        assert_eq!(fs::read(&path)?, bytes);
        assert_eq!(paths(&directory.join("databases.json"))?.len(), 1);
        super::super::open_files::forget(&path);
        fs::remove_dir_all(directory)
    }
}
