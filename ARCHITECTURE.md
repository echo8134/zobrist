# Architecture

zobrist is a personal chess database in Rust. It is developed on Linux and must keep building on macOS and Windows.

## Crates

| Crate | Role | May depend on |
|---|---|---|
| `crates/core` | Chess domain model, no I/O | no workspace crate |
| `crates/store` | Native format and shared game file writes | core |
| `crates/engine` | Local UCI process control | core |
| `crates/online` | Every outgoing connection to a chess site | core, store |
| `crates/cli` | Terminal commands that import, list, query and write games | core, store, engine, online |
| `crates/app` | Tauri shell with the React view in `crates/app/view` | core, store, engine, online |
| `crates/server` | Web server for reference collections and analyses | core, store |

These are the only allowed workspace edges, and nothing depends on `cli`, `app` or `server`. `scripts/check-deps.sh` enforces them for direct normal and build dependencies, not dev-dependencies, and a new crate goes into that script and this table together. `core` may use only `shakmaty` and `pgn-reader`, and a new `core` dependency needs the maintainer's approval and a Decisions entry. Only `app` may depend on `tauri` crates and only `online` on `reqwest`. No crate may depend on `rusqlite`.

## Invariants

- Domain, persistence, engine, and application logic live only in Rust. The view renders state, forwards user intent, and keeps only UI-local state.
- External data is parsed at the boundary (PGN, UCI, database segments, IPC). Internal code trusts its types.
- Illegal states are unrepresentable. Prefer a type that cannot hold a bad value over a check that rejects one.
- The desktop view is a pure consumer of IPC types generated from Rust. The web client uses the server's JSON endpoints and renders positions supplied by Rust.

## Storage and recovery

A write through `store` stages and verifies a new file before it publishes, so a failure before publication leaves the original intact. Native appends keep the numbers and order of existing games. A PGN edit keeps every other byte of the file. An import of only new games publishes nothing when no game is new.

The desktop keeps up to 20 earlier states of each saved PGN. A normal save can still succeed when recording history fails, and the player sees a warning. Restoring a state or deleting a game requires a durable copy of the current bytes first. Save detects an outside change to the file, even after a restart. A damaged session or file list is kept under another name before it is replaced. Once publication begins, the app finishes the file write before it exits.

## Concurrency

Rust owns every open game. The desktop locks open games only for the steps that touch them, and file, network and engine I/O run outside that lock. An exclusive OS lock on app.lock lets one process own one profile.

## Trust boundaries

The desktop keeps its account tokens and the cloud access code in Rust, never in the view.

- The Lichess grant lives in accounts.json with mode 0600 on Unix and asks only for `study:read`. Revisit credential storage before asking for write access to a Lichess account.
- The desktop WorkOS sign-in discards its tokens and grants no desktop API access.
- The read-only Zobrist Cloud preview is off unless `ZOBRIST_CLOUD_ORIGIN` names an HTTPS origin, or an HTTP origin with a literal loopback address, and standard input supplies its code.
- The engine catalog pins the size and SHA-256 of every download, never runs an installation script, and takes a build identifier from the view, never a URL.
- The Windows ChessBase import runs a separate private program, so no reader or licensed data enters the source tree.

The server listens on 127.0.0.1 unless `--public-origin` names the HTTPS origin of a TLS proxy, and only then may `--bind` choose another address. Every route checks Host and any supplied Origin header against the configured origin, and requests other than GET and HEAD must carry Origin. Forwarded headers never grant access.

Every API request is checked against configured grants. A WorkOS profile key derives from both the application client ID and the stable WorkOS user ID, and other accounts use IDs from the configuration. Display names and email addresses never grant access.

A collection ID names one read-only snapshot until the process exits. Private analyses belong to one stable user ID within one configuration. Analysis versions never replace each other, and a user ID is never reassigned. Error reports are off by default and carry no request, game or user data.

## Decisions

A decision that is hard to reverse gets an entry here that records the choice, its rationale, the rejected alternatives, the constraints it sets and when to revisit it.

### Rust for all logic

The type system and clippy reject whole classes of defects before review, and shakmaty and pgn-reader are a maintained Rust chess core. TypeScript on Node was rejected because it loses its types at runtime. All logic stays in Rust, as the invariants require. Revisit if a team of human developers takes over and prefers another language.

### GPL-3.0-or-later

`core` links shakmaty and pgn-reader, which are GPL-3.0-or-later without a linking exception, so a distributed binary must be GPL. MIT with Apache-2.0 was rejected because it cannot cover a GPL-linked binary. A piece set needs a GPL-compatible license, and `deny.toml` lists the allowed licenses. A bundled GPL engine ships with the GPL text and a pointer to its source. Revisit if `core` stops linking a GPL chess library.

### Tauri 2 with React for the desktop UI

A trial build rendered the board, notation and game list correctly on Linux. egui was rejected because React with CSS gave the board and notation a more polished visual design. Generated IPC types and one typed command let the TypeScript check reject a call that Rust does not know. Opening, playing and navigating return a single game snapshot, so board and notation never describe different positions. The view uses plain CSS and builds its own controls. Revisit, with egui in `app` as the fallback, if the notation panel or game list stays unacceptable or the webview fails on Linux.

### Components as the unit of the view

A component is one topic in one folder under `crates/app/view/src/components`, listed once in `crates/app/view/src/components/list.ts`. `crates/app/view/src/component.ts` is the only way a component reaches the board, the frame or another component. A need that crosses components becomes a notice there, never an import. A component imports only its own folder, the contract, the IPC module, the generated types and the shared controls. Only the list imports a component, and the board and the shared controls never import the frame. The noRestrictedImports rule in `crates/app/view/biome.json` enforces this by matching import text, so component folders stay flat and the view has no path aliases. A shared store was rejected because it gives one state two writers. Revisit if components need to share something a notice cannot carry, or if one component needs another's state.

### The board page as a tree of tiles

The layout in `crates/app/view/src/frame/tiles.ts` is a tree of splits. A gap belongs to exactly one split, so a resize changes only the tiles on either side of it. A grid of cells was rejected because it allows holes. No tile name is given twice at one time. Every layout change goes through the functions of the tree. A saved layout stores the tree and the tiles, never pixel sizes. A tile is never scaled, because the board measures its box on screen. Revisit if a tile must float, stand in its own window, or hold tabs.

### Local engine analysis on the board

The desktop runs the registered engine as a child process over UCI, so a player can choose any installed executable. Linking engine libraries was rejected because each choice would need a new build. Each polled answer names the game, position revision and search, so a late answer cannot describe the wrong position. Revisit polling if delivering analysis measurably delays play or navigation.

### One client for outgoing connections to chess sites

`zobrist-online` owns each site's request limits, cooldown and cache, and one HTTP client serializes all requests. Code in each interface was rejected because it duplicates the request rules. A cloud engine receives only the displayed position, and only after the player starts it. Future site connections belong in this crate. Revisit if a provider requires a transport the client cannot support.

### A native file format for the game store

`store` keeps a database in one checksummed file of its own format, and a reader verifies the checksums before it trusts the data. Appending writes a verified longer file, indexes live only in memory, and PGN stays the exchange format. The gate forbids `rusqlite` in favour of this format. After the first release, a format change needs a reader for the old version or a migration. Revisit persistent indexes if first-use measurements justify a versioned format extension.

### Personal PGN files on the desktop

The desktop references PGN files and folders where they are, and a save writes back to the same file. A single managed folder was rejected because players would have to move their collections. History belongs to each absolute path, so a moved file leaves its history behind. Revisit path ownership if history must follow a moved file, and storage if a collection must travel between computers.

### Releases from release-plz

release-plz keeps one release PR that raises the inherited version in `[workspace.package]` and writes the changelog from PR titles. release-please was rejected because it cannot raise an inherited version. A `feat`, `fix` or `perf` title becomes a changelog line, tags keep the form `vX.Y.Z`, and tests read the version from the manifest. Revisit if release-plz stops raising an inherited version.
