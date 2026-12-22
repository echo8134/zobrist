# Architecture

This document is the map a reader opens first. It names the parts of zobrist and the rules that hold them together. It does not repeat what a file already lists. Everything marked planned does not exist yet.

## Bird's eye view

zobrist is a personal chess database desktop app written in Rust. It is meant to store the maintainer's own games, search them, and run a UCI engine for analysis. It is developed on Linux and is meant to run on macOS and Windows as well.

The program is a set of Rust crates with one direction of dependency. A pure domain model sits at the bottom. Persistence, engine management, and connections to chess sites sit on top of it. Two user interfaces, a CLI and a Tauri desktop shell with a React view, sit at the top and own no chess logic.

## Code map

### `crates/core` (zobrist-core)

The chess domain model. Pure. No IO and no framework dependencies.

### `crates/store` (zobrist-store)

Creates a game database in zobrist's own file format, verifies its checksums, and reads its games in order. The CLI and the app use the same streaming PGN import to create a new database and report problems in source order. It also reads one game of a PGN file by its number, adds games to a PGN file, and replaces one game of a PGN file. Adding and replacing keep every other byte of the file. It builds the row that a list shows of a game, so the CLI and the app list the same values. Native collection queries filter and sort game headers before paging. Each result keeps its original game number. Exact position search counts each game once, at its first main-line match. A candidate filter in memory narrows the search. Legal replay and position equality determine matches.

### `crates/engine` (zobrist-engine)

Runs a local UCI program and collects the lines it reports for each search. It uses the standard library.

### `crates/online` (zobrist-online)

Owns outgoing connections to chess sites. It can open one finished standard game from a Lichess link or download a player's public games for an inclusive range of UTC dates. For a player download, it gives the exported PGNs to `store` and appends them as a batch after the download finishes. When a player asks from the board, it sends the current FEN to the Lichess endgame tablebase and returns the position and move outcomes from the moving side's perspective.

### `crates/cli` (zobrist-cli)

The first user interface and the agents' test bed.

### `crates/app` (zobrist-app)

Tauri shell with a React view. The view lives in `crates/app/view` and reaches Rust through one command that takes a typed request and returns a typed response. The view is built from components, which `crates/app/view/src/components/list.ts` lists. The shell depends on `core` for games, `store` for PGN files, `engine` for board analysis, and `online` for games opened from links. It holds the lock on its open games only for the steps that touch them. File, network, and engine I/O run outside that lock. The Databases page keeps references to native files in the app's data directory and asks `store` to verify, count and browse a selected collection. Opening a native game puts a copy in a board tab with no PGN save target. The Databases pane follows the current position in one local collection while visible. Searches reuse verified files and their indexes across moves. The shell checks the file identity and revision before and after each search. On Windows it uses `same-file` for file identity.

Before starting the window toolkit, the shell takes an exclusive OS lock on app.lock in its local data directory. It resolves this folder with `dirs` and the identifier from Tauri's app configuration. It holds the lock until exit so only one process can use the boards and file collection in that directory.

On User, the shell opens the Lichess authorization address in the system browser and keeps one sign-in pending across page changes. A matching callback finishes the attempt even if the player selects Cancel during the exchange. The browser receives confirmation after the shell publishes the account file. If that write fails, the app requests withdrawal once. If withdrawal also fails, User adds instructions for withdrawing access at Lichess to the account storage error. The view requests the account row through typed IPC. The shell stores the account id, display name and grant together in accounts.json in its local data directory. On Unix it creates the staging file with mode 0600 and renames it into place under the accounts lock. The grant stays in Rust and is used to identify the account and withdraw access. Public game downloads use the connected name. Revisit credential storage before requesting permission to change anything on a Lichess account.

The shell keeps the open boards in boards.json beside files.json in the app's local data directory. It writes the session after board changes settle and flushes pending changes on a normal quit. For a board from a PGN file it also keeps the game as last read or saved there, so Save can detect a change to the file even after a restart. When the player deletes that game, the board retains its moves and its session origin becomes `"deleted"`, so it can be saved as a new game after a restart.
Closing the window waits for a running PGN import or player download. Closing it again discards unfinished work and still saves the open boards. Once a task starts publishing its result, it finishes that write before the app exits.
If a saved session is damaged, the app keeps the original, saves the boards it can read for the next start, and tells the player where it kept the original file.

### `scripts/`

The quality gate. `scripts/check.sh` is the entry point. Each script says in its first lines what it checks.

## Dependency direction

```
core  <-  store, engine, online  <-  cli, app
store <-  online
```

Read each arrow as "is depended on by". `store`, `engine`, and `online` may depend on `core`. `cli` and `app` may use each of these crates and `core` directly. Nothing depends on `cli` or `app`. `core` depends only on the pure chess crates that `scripts/check-deps.sh` allows, and never on IO or framework crates. No workspace crate may depend directly on `rusqlite`. Only `app` may depend directly on the `tauri` crates. Only `online` may depend directly on `reqwest`.

`scripts/check-deps.sh` holds this rule as data and enforces it. The rule covers normal and build dependencies, not dev-dependencies.

## Invariants

- Domain, persistence, engine, and application logic live only in Rust. The view renders state, forwards user intent, and keeps only UI-local state.
- External data is parsed at the boundary (PGN, UCI, database segments, IPC). Internal code trusts its types.
- Illegal states are unrepresentable. Prefer a type that cannot hold a bad value over a check that rejects one.
- The view is a pure consumer of IPC types generated from Rust.

## Decisions

A decision belongs here when a single PR cannot undo it without pain. Examples are the language, the license, the storage format, the UI toolkit, and a new dependency of `core`. Each entry gives the choice, the reason that decided it, the rejected options, the consequences that later work must respect, and the condition under which to revisit it. Edit the entry when the decision changes.

### Rust for all logic

Ownership, exhaustive matching, and the type system reject whole classes of defects before review, and clippy turns the lint set into a gate. shakmaty, pgn-reader, and shakmaty-syzygy are a maintained chess core in the same language. Rejected options: TypeScript on Node loses its types at runtime, Python has optional typing and awkward desktop packaging, and C++ with Qt costs memory safety and adds build complexity.

Revisit if a team of human developers takes over and prefers another language.

### GPL-3.0-or-later

`core` links shakmaty and pgn-reader, and will link shakmaty-syzygy. All three are GPL-3.0-or-later without a linking exception, so a distributed binary must be GPL as a whole. The MIT chess crates cozy-chess and owlchess have no PGN reader. Rejected options: no license and the PolyForm licenses are not GPL-compatible, AGPL-3.0 adds a network clause that a desktop app does not need, and MIT with Apache-2.0 cannot cover a binary that links a GPL library.

The license binds later work in two places. A piece set must have a GPL-compatible license. cburnett, merida, and chessnut qualify, and alpha and the CC BY-NC sets do not. A UCI engine runs as a separate process, which the GPL treats as an aggregate. If a release ever bundles a GPL engine, it must ship the GPL text and a pointer to the engine's source.

`deny.toml` lists the allowed licenses. Revisit if `core` stops linking a GPL chess library.

### Tauri 2 with React for the desktop UI

The app needs a board, a notation panel with nested variations, and a large game list, and it should have a modern web look. A trial build rendered correctly on Linux with Wayland. Rejected options: egui is pure Rust with headless tests but lost on look, the release notes of iced do not mention accessibility, Slint adds a third language, and the renderer of Dioxus native is in beta.

The invariants limit the cost of the second language. The TypeScript toolchain is strict TypeScript, Biome, and Vitest, and Vitest tests only UI-local state. A board component such as chessground is allowed as a view-only dependency.

ts-rs generates the IPC types, and every call from the view goes through one command that takes a typed request and returns a typed response, so the TypeScript check rejects a call that Rust does not know. Rejected option: tauri-specta also writes one function per command and checks more by itself, but its version for Tauri 2 is a release candidate. A later switch touches the type module, the command, and the one file through which the view calls Rust.

Rust owns every open game. Opening, playing, and navigating return the whole picture of the game from one editor. The view can draw the board and notation together without applying a sequence of changes or combining separate answers that might describe different positions. This sends the whole notation even after a single move. Revisit the choice if a game grows large enough for a player to notice the delay. A switch would touch every view component that reads the picture.

The view is styled with plain CSS and builds its own controls. It uses no component library and no utility-class framework. The design is hairlines, text, and a few controls, and a library brings a look of its own that zobrist would have to undo. `crates/app/view/src/design.css` holds the design values, and each component has a stylesheet of its own. The cost is that zobrist builds and tests every control itself, also the hard ones that come later, such as the long game list and the tiles. A later switch touches every component. Revisit this choice when a control costs more to build than a library costs to restyle.

Revisit if the notation panel or the large game list cannot be made acceptable, or if the webview fails on Linux, the development platform. The fallback is egui in `app`, which leaves `core`, `store`, and `engine` unchanged.

### Components as the unit of the view

The view is built from components. A component is one topic of the app, such as the engine or the databases, in one folder under `crates/app/view/src/components`. It offers a page of its own, a face beside the board, or both. `crates/app/view/src/components/list.ts` is the one list of components, and the icon bar, the pages, Home, and the faces beside the board derive from it. `crates/app/view/src/frame/layout.ts` orders the faces in the column beside the board. A face that it does not name stands at the end of that column. The frame holds the set of panes that are on for all boards while the app runs. View lists the panes in column order. Notation is always on and has no menu entry. A new component is a new folder and one entry in that list, and no other file changes. Before, the page area and the icon bar each named every page, and the board page put the faces together itself. A board tab can also show tiles in place of the board and its column. A face is then the content of a tile, and the entry of its component names the facts of that tile: the word for one tile, how many may be open, the minimum size, and the zone of the automatic layout. The next decision describes the tiles.

`crates/app/view/src/component.ts` is the contract and the only way a component reaches the board, the frame, or another component. A need that crosses components becomes a notice in the contract, never an import. The frame imports the board, and both import the contract, the IPC module, the generated types and the shared controls. A component imports only its own folder and those four. Only the list imports a component, and only through its folder. The board and the shared controls import nothing of the frame. The Biome rule noRestrictedImports in `crates/app/view/biome.json` rejects every other import with a message that names the fix, and a unit test fails when a component folder has no entry in the list. The rule matches the import text, so component folders stay flat and the view has no path alias.

The Game, Edit, and View menu row stands above the board and its column. The menu entries and the icons above the notation share their actions. The menu row, Save and the game data belong to the board and cannot be switched off, because Save opens the game data form for a game without a file. The name of a component is its key, so the engine keeps the one name Engines for its page and its face.

Switching a pane off or closing a tile removes its face and ends its task. In a mode of the board, set-up or pasted PGN, the board page removes the faces. A face that keeps a running task, such as the engine analysis, says so and is only hidden.

Rejected options: folders without a contract leave the frame and the board naming every page and face. One method per edit on the handle moves the callbacks instead of removing them. A place in the entry of each component makes a layout change edit every component. A shared store that components write gives one state two writers. Events open to every component hide who reacts. TypeScript project references need one configuration per component.

Revisit if a need between components cannot be told as a notice, or if a component needs the state of another component.

### The board page as a tree of tiles

The board page becomes a set of tiles that the player arranges: board, notation, engine, comments, endgame tablebase, and databases. The tiles are a way to show a board tab, not a page of the frame, because a tile shows a game, and a game lives in a board tab. The tile of the board holds the board of that game. A tile of another kind holds the face of its component, the same face that stands in the column. Until the column goes, the entry `Show as tiles` in View switches the tiles on for all board tabs. A mode of the board, set-up or pasted PGN, shows the board and the panel of the mode for as long as it lasts. The tiles are hidden meanwhile and stay in the page, so a face that keeps a running task keeps it.

The layout is a tree of splits in `crates/app/view/src/frame/tiles.ts`. A leaf is a tile. A split is a row or a column of at least two parts, and each part has a share of the split. A row never holds a row and a column never holds a column, because one function builds every split and joins such a child into its parent. The kinds of tiles are the board and one kind for each component with a face. The table of kinds takes the limit, the minimum size, and the zone of such a kind from the entry of its component, so a new kind is a new component and no other file changes. Pure functions add a tile, close one, resize at a gap, and lay out all tiles again. One more function turns the tree and the size of the page into the rectangles of the tiles and of the gaps between them, and holds every minimum size. `crates/app/view/src/frame/TileLayer.tsx` draws these rectangles for every kind and keeps no layout of its own. The tree decided the choice: a gap belongs to exactly one split, so a resize names the tiles that pay for it, and no arrangement has a hole.

The frame holds the tiles, the tree, whether the layout is automatic or custom, and whether board tabs show tiles, while the app runs. This is state of the view only. The frame hands the board page the menu entries of the tiles and one function that draws them, and the board page gives that function the content of a kind. So the board still imports nothing of the frame, and a kind says nothing about its content. The board takes its size from the box of its tile through the stylesheet, and no code measures it. A tile is a container with the name `tile`, and the stylesheet of a face asks that container for the rules of a tile. So the code of a face does not know whether it stands in a tile or in the column. The automatic layout is a function of the open tiles alone. A resize makes the layout custom, and from then on a new tile takes its room at one place and the rest of the arrangement stays.

Later work must respect four things. A tile is known by its name, so a name is never given twice at one time. Every change of the layout goes through the functions of the tree, and a new one, such as moving a tile, is one more function there. A kept layout stores the tree and the tiles, never pixel sizes, because the rectangles follow from the page. A tile moves, changes its size, and fades, and it is never scaled, because the board component measures its box on the screen and would keep the scaled size.

Rejected options: a grid of cells in which tiles span cells allows holes, and a resize of one tile does not say which other tile pays for it. Fixed zones without a tree cannot hold an arrangement that the player makes. Hairlines between the tiles without a gap lost against the tiles with a gap when the maintainer tried both looks. Replacing the board page in the first step would leave the app without a working board until the tiles have their content. A page of its own for the tiles would need the menus, the keys, the save, and the game data form of the board page a second time. A docking package brings a look and a model of its own, and the view builds its controls itself.

Revisit if a tile must float above the others or stand in a window of its own, or if tabs inside one tile are wanted. The tree holds neither.

### Local engine analysis on the board

The desktop starts the registered program as a child and speaks UCI over its standard streams. This lets players choose an installed executable independently of how zobrist was built. Linking engine libraries would require a new build for each choice.

While the engine runs, the view polls through the typed request. Opening the engine pane starts analysis. The view remembers the requested number of lines across boards while the app runs, starting at two. Each poll carries that count. The engine limits it to the program's maximum or five, whichever is smaller, and returns both the effective count and the limit.

Each answer identifies the game, its position revision and the search, so a line arriving after a move or restart cannot appear on the wrong board. Sending unsolicited updates would change the one-request, one-answer contract. Revisit polling if delivering analysis to an active board measurably delays play or navigation.

### One client for outgoing connections to chess sites

The CLI and desktop both open public Lichess links through `zobrist-online`. The crate owns the provider's HTTPS address, request limits, and cooldown. It uses `reqwest` (MIT OR Apache-2.0) with native TLS and returns game types from `zobrist-core`. Keeping this code in each interface would duplicate the request rules. Putting it in `core` would give the chess model an I/O dependency.

For a player download, `online` uses `time` to convert the selected UTC dates and `serde_json` to extract the PGN from each export record. Its dependency on `store` lets both interfaces call one operation that publishes the entire batch or reports a refusal. The PGN keeps its variant tags and annotations, and the local destination path stays on the device. After the export is complete, the batch uses the same staged write as other PGN saves. A desktop caller can supply its history folder and receive a capture warning. The CLI supplies no history folder.

For Lichess sign-in, `online` creates a PKCE challenge and binds a temporary listener on the loopback interface. It checks the callback path and state before exchanging the code and reading the account. The same HTTP client serializes these operations and grant withdrawal with other site requests. It sends a bearer token only to the account or withdrawal endpoint and disables redirects.

Future connections to chess sites belong in this crate. Revisit the client choice if a provider requires a transport it cannot support.

### An own file format for the game store

`store` keeps a database in one file of its own format. The file is a sequence of immutable segments with checksums. A segment holds its games by column: fixed-width fields for the game list, dictionaries for names, the main lines as one compact stream of moves, and everything else a game holds beside them. A change appends a segment, and compaction rewrites the file.

A scan over this layout answers position searches, sorted lists, and filters fast enough at millions of games, with no index and no stored sort order, so one format serves every database size and no database engine is needed.

`store` owns the format and its version number, and a reader verifies the checksums before it trusts a segment. PGN stays the exchange format. After the first release, a change of the format needs a reader for the old version or a migration.

Revisit if a scan cannot answer a kind of query fast enough. The first answer is then an index part inside this format, not another store.

### Personal PGN files on the desktop

The Files page keeps references to PGN files and folders. A player can keep a repertoire in one folder and tournament games in another, close the app, and find both again on the next start. Opening a PGN keeps it in place. Saving an edit writes to that same file. The app stores the paths in files.json in its local data directory, which Tauri resolves with `app_local_data_dir()` for `io.github.echo8134.zobrist`.

The app keeps a verified copy of that list in files.last-good.json. If the live list becomes unreadable, the player can recover it from Files. Recovery preserves the damaged bytes under a fresh name before replacing the list. It only changes collection metadata.

When creating a PGN, the native save dialog starts in the selected folder. Without a selected folder, it suggests a folder named `zobrist` inside the personal Documents directory reported by the operating system. When the system has no Documents directory, the player chooses the destination in the dialog. The player can change the suggested location before saving.

Desktop saves keep the 20 most recent pre-change states of each PGN under pgn-history in the app's local data directory. Each resolved absolute PGN path owns its own folder. Moving or removing the PGN leaves its states at the original path. Keeping each state's raw bytes, capture time, size and checksum in a separate file lets a player restore annotated or damaged PGNs exactly and keeps the other states usable if one is damaged.

A board save can succeed when recording history fails and tells the player why. If another change holds the PGN's history lock, saves and restores wait up to five seconds. If the lock is still held, the app refuses the change so the player can retry. Restoring requires a verified state and a durable copy of the current bytes so the player can undo the restore. Deleting a game also requires that copy and confirmation for the listed version of the file. Save, restore and delete publish through the store's staged PGN write. The desktop supplies the history root and the command line currently supplies none. Revisit path ownership if players need history to follow a file to a new location.

A single managed folder would require players to move or copy existing collections. Resolving a new name against the app's launch directory made its location depend on how the player started the app. The desktop shell uses `tauri-plugin-dialog` to offer the system's file, folder and save dialogs. Revisit the storage choice if players need a collection that travels between computers.

### Releases from release-plz

release-plz turns the PR titles into releases. It keeps one release PR open that raises the version in `[workspace.package]` and adds a section to the changelog. The merge of that PR creates the tag `vX.Y.Z` and a draft GitHub release, and `.github/workflows/release.yml` attaches the command line program and the AppImage for Linux and publishes the draft. release-plz was chosen because it reads the last version from the git tags and raises a version that every crate inherits from the workspace. Rejected options: release-please cannot raise a version that crates inherit from the workspace, which is its open issue 2111. A workflow of our own around a release notes script kept hand-written notes, but zobrist would own and test a release tool.

The choice binds later work in three places. A `feat`, `fix`, or `perf` PR title is a line of the changelog, and every other type asks for no release. Tags keep the form `vX.Y.Z`, because a release tool finds the last release by its tag, so a later switch of the tool must keep that form. A release PR changes only the version fields, `Cargo.lock`, and the changelog, so a test that needs the version takes it from the manifest and never from a literal.

`release-plz.toml` holds the settings. Revisit if release-plz stops raising a version that the crates inherit from the workspace.

## Gate and CI

There is one gate, `scripts/check.sh`, and CI runs the same script. The steps live in the script, the lint levels in `Cargo.toml`, and the workflows in `.github/workflows/`. Beside the gate, the workflow `release` makes the releases that the Decisions entry describes. On a pull request that changes the release files, it builds them and publishes nothing.

The macOS and Windows jobs only build the view and run `cargo check`. zobrist ships no build for these systems yet, and the jobs keep the code portable until it does. A failure blocks a merge, because code now touches the operating system.

## Documents

Each kind of document stays true in a different way.

- The Decisions section of this file records the outcome of each decision that is hard to reverse. An entry changes when its decision changes. The research and the discussion that led to a decision stay outside the repository.
- Specs are GitHub issues. An issue says what the next step builds. It closes with its PR, and after the merge the tests are the spec.
- `AGENTS.md` holds the rules for agents. It changes when a rule is added or dropped.
- This file is the map. It changes when a crate, a dependency edge, or an invariant changes, not with every PR.
- Rustdoc is the API documentation. The gate fails on `missing_docs` and runs the doc tests.
- Research notes stay outside the repository. A document that is right for an hour has no place next to code.
