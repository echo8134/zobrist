//! Runs a UCI engine for a zobrist server and apart from it, so that a faulty engine can neither
//! read nor slow down what the server does. The server speaks for the player, whom this program
//! never learns about.

#[cfg(unix)]
mod host;

use std::path::PathBuf;

use clap::Parser;

#[derive(Parser)]
#[command(about = "Run a chess engine for a zobrist server on this computer")]
#[cfg_attr(not(unix), expect(dead_code, reason = "only Unix has the socket"))]
struct Arguments {
    /// The UCI engine to run.
    #[arg(long)]
    engine: PathBuf,
    /// Unix socket to create. Whoever may write to it can use the engine.
    #[arg(long)]
    socket: PathBuf,
    /// Search threads of the engine.
    #[arg(long)]
    threads: u32,
    /// Megabytes for the hash table of the engine.
    #[arg(long)]
    hash: u32,
}

#[cfg(unix)]
#[tokio::main(flavor = "current_thread")]
async fn main() -> std::io::Result<()> {
    use std::collections::BTreeMap;

    let arguments = Arguments::parse();
    let host = host::Host::new(
        arguments.engine,
        BTreeMap::from([
            ("Threads".to_owned(), arguments.threads.to_string()),
            ("Hash".to_owned(), arguments.hash.to_string()),
        ]),
    )?;
    let listener = tokio::net::UnixListener::bind(arguments.socket)?;
    axum::serve(listener, host::router(host)).await
}

#[cfg(not(unix))]
fn main() -> Result<(), &'static str> {
    Arguments::parse();
    Err("This program needs a system with Unix sockets.")
}
