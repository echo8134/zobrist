//! Files that the player picks on Android, which names them by an address and not by a path.
//!
//! The app copies such a file into its cache, because an import reads its source by path. The copy
//! is gone once the import ends. The app also deletes it when it starts, in case it was stopped.

use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};

use super::file_collection::{allowed_name, check_database_source};

const FOLDER: &str = "picked";

/// Deletes the copy of the last picked file.
pub(crate) fn clear(cache: &Path) -> io::Result<()> {
    match std::fs::remove_dir_all(cache.join(FOLDER)) {
        Err(error) if error.kind() != ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}

/// Makes room for a copy of the file with this name. The name comes from another app.
fn place(cache: &Path, name: &str) -> io::Result<PathBuf> {
    let name = allowed_name(name);
    check_database_source(Path::new(&name))?;
    clear(cache)?;
    let folder = cache.join(FOLDER);
    std::fs::create_dir_all(&folder)?;
    Ok(folder.join(name))
}

#[cfg(target_os = "android")]
mod android {
    use serde::Deserialize;
    use serde_json::json;
    use tauri::plugin::{Builder, PluginHandle, TauriPlugin};
    use tauri::{Manager as _, Url, Window, Wry};

    use super::{PathBuf, clear, io, place};

    /// The Kotlin class of the same name.
    struct PickedFiles(PluginHandle<Wry>);

    #[derive(Deserialize)]
    struct Name {
        name: String,
    }

    pub(crate) fn plugin() -> TauriPlugin<Wry> {
        Builder::new("picked-files")
            .setup(|app, api| {
                clear(&app.path().app_cache_dir()?)?;
                let class = api
                    .register_android_plugin("io.github.echo8134.zobrist.nightly", "PickedFiles")?;
                app.manage(PickedFiles(class));
                Ok(())
            })
            .build()
    }

    /// Copies the picked file if a database can be made from it.
    pub(crate) fn copy(window: &Window, address: &Url) -> io::Result<PathBuf> {
        let files = window.state::<PickedFiles>();
        let Name { name } = files
            .0
            .run_mobile_plugin("name", json!({ "address": address }))
            .map_err(io::Error::other)?;
        let cache = window.path().app_cache_dir().map_err(io::Error::other)?;
        let path = place(&cache, &name)?;
        files
            .0
            .run_mobile_plugin::<()>("copy", json!({ "address": address, "path": path }))
            .map_err(|error| io::Error::other(format!("Could not read {name}. {error}")))?;
        Ok(path)
    }
}
#[cfg(target_os = "android")]
pub(crate) use android::{copy, plugin};

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;

    #[test]
    fn a_picked_file_stays_in_its_folder_and_makes_room_for_the_next_one() -> io::Result<()> {
        let cache = tempfile::tempdir()?;
        let cache = cache.path();
        let first = place(cache, "Club.pgn")?;
        assert_eq!(first, cache.join("picked").join("Club.pgn"));
        fs::write(&first, "1. e4 *")?;
        assert_eq!(
            place(cache, "../../databases/Lines.pgn.zst")?,
            cache.join("picked").join("..-..-databases-Lines.pgn.zst")
        );
        assert!(!first.exists());
        clear(cache)?;
        clear(cache)?;
        assert_eq!(cache.read_dir()?.count(), 0);
        Ok(())
    }

    #[test]
    fn a_picture_is_refused_before_it_is_copied() {
        let cache = Path::new("/no/such/folder");
        for name in ["board.png", "pgn", "", ".."] {
            assert_eq!(
                place(cache, name).unwrap_err().to_string(),
                "Choose a .pgn, .zip or .pgn.zst file."
            );
        }
    }
}
