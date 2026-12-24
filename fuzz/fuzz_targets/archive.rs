//! Imports any bytes as a compressed PGN. The first byte chooses between Zstandard and ZIP.
#![no_main]

use std::cell::LazyCell;
use std::fs;
use std::path::PathBuf;

use libfuzzer_sys::fuzz_target;
use zobrist_fuzz::{scratch, within_memory, write};
use zobrist_store::{import_pgn, zip_pgns};

thread_local! {
    static DIRECTORY: LazyCell<PathBuf> = LazyCell::new(scratch);
}

fuzz_target!(|input: &[u8]| {
    let Some((kind, bytes)) = input.split_first() else {
        return;
    };
    DIRECTORY.with(|directory| {
        let zip = kind.is_multiple_of(2);
        let source = directory.join(if zip { "games.zip" } else { "games.pgn.zst" });
        let target = directory.join("imported.zobrist");
        fs::remove_file(&target).ok();
        write(&source, bytes);
        within_memory(input.len(), 512 << 20, 4096, || {
            if zip {
                std::hint::black_box(zip_pgns(&source).is_ok());
            }
            std::hint::black_box(import_pgn(&source, &target, |_| Ok(())).is_ok());
        });
    });
});
