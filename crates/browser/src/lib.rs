//! The Rust side of the web client, compiled to WebAssembly.

mod engine;
mod games;

pub use engine::{BrowserEngine, EngineLine, EnginePicture};
pub use games::{BrowserGame, describe_position};

use wasm_bindgen::prelude::wasm_bindgen;

/// The version that the page shows, the same as that of the desktop app.
#[must_use]
#[wasm_bindgen]
pub fn version() -> String {
    env!("CARGO_PKG_VERSION").to_owned()
}
