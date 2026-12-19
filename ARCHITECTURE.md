# Architecture

This document is the map a reader opens first. It names the parts of zobrist and the rules that hold them together. It does not repeat what a file already lists. Everything marked planned does not exist yet.

## Bird's eye view

zobrist is a personal chess database desktop app written in Rust. It is meant to store the maintainer's own games, search them, and run a UCI engine for analysis. It is developed on Linux and is meant to run on macOS and Windows as well.

The program is a set of Rust crates with one direction of dependency. A pure domain model sits at the bottom. Persistence, engine management, and connections to chess sites sit on top of it. The CLI, Tauri desktop shell and local web server sit at the top and share the same chess logic.

## Code map

### `crates/core` (zobrist-core)

The chess domain model. Pure. No IO and no framework dependencies.

### `crates/store` (zobrist-store)

Creates a game database in zobrist's own file format, verifies its checksums, and reads its games in order. The CLI and the app use the same streaming PGN import to create a new database and report problems in source order. It also reads one game of a PGN file by its number, adds games to a PGN file, and replaces one game of a PGN file. Adding and replacing keep every other byte of the file. It builds the row that a list shows of a game, so the CLI and the app list the same values. Native collection queries filter and sort game headers before paging. Each result keeps its original game number. Position search counts the first occurrence in each main line and groups results by the next move. A comparison scans the selected native files in order, computes separate continuation counts and pages through matching games across the collections. It groups copies by game identification, starting position and main line while keeping the original game numbers. Variations and notes stay in their own source. Anonymous games and repeat entries in the same file remain separate. The scan does not require an index sidecar or change the file format.

Database imports read a plain PGN, a selected PGN inside a ZIP, or a Zstandard-compressed PGN. The `zip` crate reads stored and deflated entries without extracting files. When a ZIP contains several PGNs, the player picks one by its full name. The store checks that name and checksum again before reading the game stream. `ruzstd` decodes Zstandard frames. Both streams feed the PGN reader and the same staged database writer. The Files editor continues to work with plain PGNs.

The CLI's `database reference` command builds a new snapshot from curated plain PGNs in order. The curator assigns stable GameURL tags and supplies source and license tags. The store rejects incomplete games and compares SHA-256 digests of normalized PGN exports for repeated URLs. It skips identical copies and refuses conflicting records before publication. The store uses the existing `sha2` package to keep one digest per URL in memory. Regular PGN imports and merges keep duplicates.

### `crates/engine` (zobrist-engine)

Runs a local UCI program and collects its name, ranked lines, depth and search speed. It reads advertised options and validates values against the program's current UCI declarations. It uses the standard library.

### `crates/online` (zobrist-online)

Owns outgoing connections to chess sites. It can open one finished standard game from a Lichess link or download a player's public games for an inclusive range of UTC dates. For a player download, it gives the exported PGNs to `store` and appends them as a batch after the download finishes. When a player asks from the board, it sends the current FEN to the Lichess endgame tablebase and returns the position and move outcomes from the moving side's perspective.

### `crates/cli` (zobrist-cli)

The first user interface and the agents' test bed.

### `crates/app` (zobrist-app)

Tauri shell with a React view. The view lives in `crates/app/view` and reaches Rust through one command that takes a typed request and returns a typed response. The view is built from components, which `crates/app/view/src/components/list.ts` lists. The shell depends on `core` for games, `store` for PGN files, `engine` for board analysis, and `online` for games opened from links. It holds the lock on its open games only for the steps that touch them. File, network, and engine I/O run outside that lock. The Databases page keeps references to native files in the app's data directory and asks `store` to verify, count and browse a selected collection. Opening a native game puts a copy in a board tab with no PGN save target. Beside the board, each database pane shows the moves and games at the current position in its selected collection. Compare shows the share of continuations in each selected source and the joint game list. Selecting a source opens its position matches or its full catalogue. Opening a match puts the copy at the first matching main-line position.

Before starting the window toolkit, the shell takes an exclusive OS lock on app.lock in its local data directory. It resolves this folder with `dirs` and the identifier from Tauri's app configuration. It holds the lock until exit so only one process can use the boards and file collection in that directory. The shell rejects Tauri directory overrides before taking the lock. New Unix profiles use mode 0700. Windows files inherit the user's local app data permissions. The Linux WebDriver suite explicitly identifies its isolated XDG data root. An existing personal profile may be relocated through a link. Import sources and test profiles must be ordinary directories. A named test build uses its own identifier and executable name on every platform.

Zobrist Cloud is a read-only preview source in one Rust module and one React view. It is off unless the app starts with `ZOBRIST_CLOUD_ORIGIN` set and the first piped line of standard input holds a secret code of 32 to 512 visible ASCII characters, with no spaces or control characters. The origin must use `https`, or `http` with a literal loopback address. A silent open pipe can block startup. That code stays only in the memory of the Rust process and is never passed to the React view. The session is separate from local and WorkOS accounts.

Startup and an inherited source trigger no network requests. Only server-confirmed collections are listed. Only an account switch or a 401 invalidates the session. A collection 404 hides that collection, and a game 404 refuses only that game. Scans run serially, identical scans in flight share one request, and each times out after 120 seconds.

Rust compares positions by full chess equality. Mixed comparison places cloud results beside local collections and Lichess, with game lists kept separate. Accepting opens only the newest prepared game as a new game at its verified ply, with no linked save file.

The optional Zobrist account on User is independent of the local profile and chess sites. The shell opens WorkOS Google sign-in in the system browser with a fresh state and PKCE verifier from the OS random source. It binds a one-use IPv4 loopback listener on an OS-selected port before opening the browser. Only a matching host, path and state can complete sign-in. Cancel invalidates that attempt until the shell accepts the callback. The exchange then finishes even if the player changes pages.

Rust sends the code and verifier directly to WorkOS using native TLS with redirects disabled. The shell derives the same private profile key as the web preview from the public application client ID and WorkOS user ID. It uses the direct response for local identity and expiry only. It discards both tokens, keeps the session in memory and sends only presentation data to the view. Sign-out forgets the session before opening WorkOS in the browser. Expiry and app exit also end the local session. No desktop API access follows from a display name or a profile key. A future desktop client needs a server-verified session and the authoritative profile from `GET /api/me` before accessing private data.

On User, the shell opens the Lichess authorization address in the system browser and keeps one sign-in pending across page changes. A matching callback finishes the attempt even if the player selects Cancel during the exchange. The browser receives confirmation after the shell publishes the account file. If that write fails, the app requests withdrawal once. If withdrawal also fails, User adds instructions for withdrawing access at Lichess to the account storage error. The view requests the account row through typed IPC. The shell stores the account id, display name and grant together in accounts.json in its local data directory. On Unix it creates the staging file with mode 0600 and renames it into place under the accounts lock. The grant stays in Rust and is used to identify the account and withdraw access. Public game downloads use the connected name. Revisit credential storage before requesting permission to change anything on a Lichess account.

The shell keeps the open boards in boards.json beside files.json in the app's local data directory. It writes the session after board changes settle and flushes pending changes on a normal quit. For a board from a PGN file it also keeps the game as last read or saved there, so Save can detect a change to the file even after a restart. When the player deletes that game, the board retains its moves and its session origin becomes `"deleted"`, so it can be saved as a new game after a restart.
Closing the window waits for a running PGN import, player download or engine installation. Closing it again discards unfinished work and still saves the open boards. Once a task starts publishing its result, it finishes that write before the app exits.
If a saved session is damaged, the app keeps the original, saves the boards it can read for the next start, and tells the player where it kept the original file.

### `crates/server` (zobrist-server)

The server listens on 127.0.0.1 by default. A reverse proxy can terminate TLS for a fixed HTTPS origin supplied with `--public-origin`. Only this mode allows a different listener IP with `--bind`. The proxy must preserve the public Host including any non-default port and keep the HTTP listener private. Every route checks the Host and any Origin header against the configured address. Requests other than GET and HEAD require that Origin header. Forwarded headers never determine a redirect or grant access.

The server opens the configured native reference collections read-only at startup. A collection ID refers to that open snapshot for the lifetime of the process. Use a new ID when changing the numbering of games. The position endpoint returns continuations, counts, the next FEN for each move and a page of at most 100 matches. The game endpoint supplies the main line with a position per ply and the original game's PGN. Blocking reads and parsing run off the network runtime.

The independent React entry at `crates/app/view/web.html` shares the desktop design values and the read-only board. Its same-origin client lives in `crates/app/view/src/web`. It keeps the local preview access code in memory and requests only collections granted to the signed-in user. Public browser assets are registered at startup. The server checks authorization on every API request, including direct game reads. Grants come from configuration. Local preview codes are independent of a player's Lichess connection.

An optional `workos` configuration enables Google sign-in for the web client. The server binds a one-use authorization request to the browser and exchanges the code with WorkOS using Proof Key for Code Exchange (PKCE). It uses `ureq` with native TLS off the network runtime. Neither a client secret nor an OAuth token belongs in the web client. Local sign-in requires port 8134 and uses the registered loopback callback and default logout destination. Behind the proxy, the callback uses the public origin with the path /auth/callback and logout returns to the root of that origin. The server marks all sign-in and session cookies Secure in this mode.

WorkOS identities use a separate namespace derived from the application client ID and the stable WorkOS user ID. Display names and email addresses never grant access. The configuration lists the reference collections available to these users. A browser session uses an HttpOnly cookie and a matching request nonce in memory. An old tab cannot save its draft under a new session. Signing out invalidates the local session before the browser visits WorkOS. Sessions also end at access token expiry or server restart.

Optional error reporting uses two independent Sentry EU destinations, both off by default. The server signals web reporting on a successful `GET /api/me` response. The signed-in web client can send only a category to the authenticated `POST /api/errors` endpoint. The server builds each event from fixed strings, a random event ID and a timestamp using the Rust SDK transport. Only the server contacts Sentry. Reports exclude request data, exception text, stack traces, game data and user context. API errors are reported only on 5xx responses.

Private analyses belong to one stable user ID within one configuration. The history directory appends the suffix `.analyses` to the complete configuration filename. Never reassign an ID to a different person. Each version holds the title and one complete PGN. The main line needs a result marker, including `*` for an unfinished game. Variation delimiters must balance. The JSON-encoded title and PGN pair is limited to 2 MiB. Requests reserve extra space for the version number so that a published analysis can always be sent back for restoration. The server checks the game with the core reader before publishing. Creating the next version uses a staged file and refuses to replace an existing version. A stale base returns HTTP 409. Restoring an old version writes a new head. The browser keeps an unsaved draft available as a separate copy. Move the entire history with the configuration and the referenced files when relocating a test instance.

### `scripts/`

The quality gate. `scripts/check.sh` is the entry point. Each script says in its first lines what it checks.

## Dependency direction

```
core  <-  store, engine, online  <-  cli, app
store <-  online
core, store <- server
```

Read each arrow as "is depended on by". `store`, `engine`, and `online` may depend on `core`. `cli` and `app` may use each of these crates and `core` directly. `server` may only use `core` and `store` from the workspace. Nothing depends on `cli`, `app` or `server`. `core` depends only on the pure chess crates that `scripts/check-deps.sh` allows, and never on IO or framework crates. No workspace crate may depend directly on `rusqlite`. Only `app` may depend directly on the `tauri` crates. Only `online` may depend directly on `reqwest`.

`scripts/check-deps.sh` holds this rule as data and enforces it. The rule covers normal and build dependencies, not dev-dependencies.

## Invariants

- Domain, persistence, engine, and application logic live only in Rust. The view renders state, forwards user intent, and keeps only UI-local state.
- External data is parsed at the boundary (PGN, UCI, database segments, IPC). Internal code trusts its types.
- Illegal states are unrepresentable. Prefer a type that cannot hold a bad value over a check that rejects one.
- The desktop view is a pure consumer of IPC types generated from Rust. The web client uses the server's JSON endpoints and renders positions supplied by Rust.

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

Rust owns every open game. A move menu reads the tools and symbols of its target from the notation without moving the cursor. Rust validates the position and edit revisions of an edit at that target. An inline editor targets the move in its context menu. An indexed edit addresses one visible comment before or after a move, including a game introduction. The index skips entries that contain only hidden commands. Older requests without an index address the text as a whole. Between consecutive moves, PGN and the native annotation stream prefix a comment on the following move with `[%zobrist before]`. The writer escapes that prefix and the escape itself with `[%zobrist literal]`. The text remains readable in other viewers. Rust carries forward hidden PGN commands for clocks, evaluations, arrows and coloured squares. An unconfirmed draft belongs to the displayed game picture and stays out of the PGN and the undo history. Promotion remaps the current path to the same node. Removing a branch containing the cursor selects the nearest surviving ancestor. Opening, playing, and navigating return the whole picture of the game from one editor. The view can draw the board and notation together without applying a sequence of changes or combining separate answers that might describe different positions. This sends the whole notation even after a single move. Revisit the choice if a game grows large enough for a player to notice the delay. A switch would touch every view component that reads the picture.

The view is styled with plain CSS and builds its own controls. It uses no component library and no utility-class framework. The design is hairlines, text, and a few controls, and a library brings a look of its own that zobrist would have to undo. `crates/app/view/src/design.css` holds the design values, and each component has a stylesheet of its own. The cost is that zobrist builds and tests every control itself, also the hard ones that come later, such as the long game list and the tiles. A later switch touches every component. Revisit this choice when a control costs more to build than a library costs to restyle.

Revisit if the notation panel or the large game list cannot be made acceptable, or if the webview fails on Linux, the development platform. The fallback is egui in `app`, which leaves `core`, `store`, and `engine` unchanged.

### Components as the unit of the view

The view is built from components. A component is one topic of the app, such as the engine or the databases, in one folder under `crates/app/view/src/components`. It offers a page of its own, a face beside the board, or both. `crates/app/view/src/components/list.ts` is the one list of components, and the icon bar, the pages, Home, and the faces beside the board derive from it. Each board component supplies its own tile name, limit, minimum size and automatic layout zone. Adding a component requires its folder and an entry in the list. The frame derives the faces and tile kinds from that same list. The next decision describes the tiles.

`crates/app/view/src/component.ts` is the contract and the only way a component reaches the board, the frame, or another component. A need that crosses components becomes a notice in the contract, never an import. The frame imports the board, and both import the contract, the IPC module, the generated types and the shared controls. A component imports only its own folder and those four. Only the list imports a component, and only through its folder. The board and the shared controls import nothing of the frame. The Biome rule noRestrictedImports in `crates/app/view/biome.json` rejects every other import with a message that names the fix, and a unit test fails when a component folder has no entry in the list. The rule matches the import text, so component folders stay flat and the view has no path alias.

Game, Edit, View and Layout stand above the tiles. View lists the tiles. Layout and the active tab's context menu switch between a split and a single view. View and the board context menu open the same appearance dialog. A player can flip the board next to move navigation. It shares the preview and saved settings with Settings, and a change applies to all boards. The engine and database split buttons follow the board menus and act on that board alone. The database button toggles the comparison tile. Its arrow offers named references in independent tiles and the source picker for the comparison. Player names head the notation, with event and opening details below them, outside the scrolling moves. The menu entries and the icons above the notation share their actions. The menu row, Save and the game data belong to the board and cannot be switched off, because Save opens the game data form for a game without a file. The name of a component is its key, so the engine keeps the one name Engines for its page and its face.

Closing a tile removes its face and ends its task. Setting up a position or pasting PGN temporarily replaces the tile area with the board and a form. During that edit only faces with a running task stay mounted, hidden under the form.

Files is the home page. The icon bar chooses one section tab that follows the player between boards and documents. The empty start shows Files, and a restored board starts without a section tab. The Files picker sends supported file types to their matching readers. A PGN opens for editing in place, with explicit conversion to a new database available from its tab. Compressed imports use a separate destination. Database and PGN documents keep independent lists mounted while the player switches tabs. Middle click opens a document or game in the background. Closing a game returns to its source document when that document is still open. The frame combines database roles, PGN files and folders into collapsible groups with one search and filter. Open offers files, folders, pasted games, Lichess links and recent items. New offers databases, PGN files and position setup.

A game loaded as a copy keeps its original PGN for comparison. Navigation leaves it clean. An edit that changes the content asks for confirmation on close until saved or undone. The optional original in a board checkpoint lets a restored copy use the same test. Older copies with no recorded original retain the conservative close prompt. Save updates an existing PGN game in place. Saving a copy opens the game data dialog and appends only after the player confirms a PGN file or a different registered native collection. Before writing, the board checks the displayed fields against the values Rust accepted. Files registers a picked PGN path only after the write succeeds.

Files registers native collections by path in databases.json. The separate library.json holds local titles, favorite flags, roles and named header queries. Both files live under the Nightly application identifier. A role groups a collection and never changes its game content. A backup writes an independent verified copy. Merge streams the sources into a fresh file, preserving duplicates and input order. Removing a collection drops only the registration.

Saving a board to a native collection requires an explicit destination in Files. The desktop checks the editor revision and refuses the board's native source, including aliases. The store streams existing games in order and appends the new game to a staged file. It verifies the result before replacing the destination. Existing game numbers stay stable. This takes time and temporary space proportional to the destination size. The board keeps a snapshot of the saved game, the new source path and the volume and file number of the verified collection across sessions. The store reads this identity from the file handle using the system metadata on Unix and the existing winapi-util package on Windows. Older sessions without this identity retain the path checks. A later save requires a new choice. Lists and position queries watching the destination refresh on success.

Database tabs and Compare use the same Rust header query and numbered sequence. Preview requests up to 1,024 main-line plies and the initial position. A database tab keeps the list and preview together. Selection and preview navigation leave all editors alone. Double-click or Enter opens a board, and middle-click opens one in the background. Open here checks the chosen position again before opening it. Compare can show the difference in move share between two sources in percentage points. Each source can have its own inclusive year range. The store applies that range before counting moves, grouping matching games and paging results. Check line scans each reference game once per explicit request. Only an observed alternative at the parent position supports a novelty. A missing position cannot mask a later supported novelty. The result belongs to one source, position revision and edit revision.

Notation display choices belong to the tile identity of one board. Training masks the continuation and annotations in that tile. Revealing one ply leaves the editor unchanged. Folding a line keeps the current move and the active comment visible.

On Windows the optional ChessBase import delegates decoding to a separate private, local program beside the executable. No reader implementation or licensed data belongs in the source tree. The shell checks the staged database and conversion report before publishing new names. It registers the collection only after publication. An error after a link succeeds reports any surviving output. PGN imports use the native streaming reader. A canceled write cannot enter publication, and a publication already in progress is allowed to finish.

The file view filters and sorts rows locally. Opening or deleting a game always uses its original number in the file, independent of the order on screen.

Rejected options: folders without a contract leave the frame and the board naming every page and face. One method per edit on the handle moves the callbacks instead of removing them. A place in the entry of each component makes a layout change edit every component. A shared store that components write gives one state two writers. Events open to every component hide who reacts. TypeScript project references need one configuration per component.

Revisit if a need between components cannot be told as a notice, or if a component needs the state of another component.

### The board page as a tree of tiles

A board tab always uses tiles. The built-in layout contains Board and Notation. When a board opens, a saved default takes precedence over inheriting the active arrangement. The optional default lives in the webview's local storage. It contains the tile kinds, the distinction between toolbar and extra engine tiles, and the split tree with proportions. Games, file paths and running engines stay out of it. View toggles individual tiles and can add multiple independent database references. The toolbar controls the selected engine on this board. Extra engine tiles added through Engine options stay independent even when restoring the layout. A gap keeps its full hit area and reveals its handle on hover, keyboard focus or drag. Each tile supplies a close action to its context menu, including the menus for moves and the board. A plain right click on a tiled board offers Flip board and Close tile. Flipping affects only that board's orientation. Shift and left click toggle a green circle. A right drag draws an arrow. Compare below board places a comparison under the board and notation and keeps the other open tiles. Arrange automatically redistributes the existing tiles without opening a new one.

The layout is a tree of splits in `crates/app/view/src/frame/tiles.ts`. A leaf is a tile. A split is a row or a column of at least two parts, and each part has a share of the split. A row never holds a row and a column never holds a column, because one function builds every split and joins such a child into its parent. The kinds of tiles are the board and one kind for each component with a face. The table of kinds takes the limit, the minimum size, and the zone of such a kind from the entry of its component, so a new kind is a new component and no other file changes. Pure functions add a tile, close one, resize at a gap, and lay out all tiles again. One more function turns the tree and the size of the page into the rectangles of the tiles and of the gaps between them, and holds every minimum size. `crates/app/view/src/frame/TileLayer.tsx` draws these rectangles for every kind and keeps no layout of its own. The tree decided the choice: a gap belongs to exactly one split, so a resize names the tiles that pay for it, and no arrangement has a hole.

The frame holds a separate layout and face identities for each board while the app runs. New tabs can inherit a copy of the active arrangement and source selections. A split pairs a board with another board, an open file or the section tab. Dragging a tab chooses the side. The divider resizes both halves. Only the focused board acts on keyboard navigation. Returning to one view leaves the other tab open. Maximizing a tile hides its peers inside that board without unmounting their faces or changing the split tree. Restoring shows the same arrangement. Neither the split nor the tile positions are written to the game session. This is state of the view only. The frame hands the board page the menu entries of the tiles and one function that draws them, and the board page gives that function the content of a kind. So the board still imports nothing of the frame, and a kind says nothing about its content. The board takes its size from the box of its tile through the stylesheet, and no code measures it. A tile is a container with the name `tile`, and the stylesheet of a face asks that container for the rules of a tile. The automatic layout is a function of the open tiles alone. Moving a tile reuses its identity in the new split. Moving or resizing a tile makes the layout custom, and from then on a new tile takes its room at one place and the rest of the arrangement stays.

Later work must respect four things. A tile is known by its name, so a name is never given twice at one time. Every change of the layout goes through the functions of the tree, and a new one, such as moving a tile, is one more function there. A kept layout stores the tree and the tiles, never pixel sizes, because the rectangles follow from the page. A tile moves, changes its size, and fades, and it is never scaled, because the board component measures its box on the screen and would keep the scaled size.

Rejected options: a grid of cells in which tiles span cells allows holes, and a resize of one tile does not say which other tile pays for it. Fixed zones without a tree cannot hold an arrangement that the player makes. Hairlines between the tiles without a gap lost against the tiles with a gap when the maintainer tried both looks. Replacing the board page in the first step would leave the app without a working board until the tiles have their content. A page of its own for the tiles would need the menus, the keys, the save, and the game data form of the board page a second time. A docking package brings a look and a model of its own, and the view builds its controls itself.

Revisit if a tile must float above the others or stand in a window of its own, or if tabs inside one tile are wanted. The tree holds neither.

### Local engine analysis on the board

The desktop starts the registered program as a child and speaks UCI over its standard streams. On Windows the child has no console, including during tests and settings queries. This lets players choose an installed executable independently of how zobrist was built. Linking engine libraries would require a new build for each choice.

On Engines, Add engine offers two choices. Use in current folder keeps the original path. Copy to Zobrist copies one standalone executable into the app's local `engines` folder before registering its path. Both actions keep the ordered paths in the profile's engines.json file. A path array selects its first entry. When another entry is the default, Rust saves the ordered paths and the default path together in one object. Selecting the first entry restores the array format. The desktop uses the is_default flag returned by Rust for each local engine. Remove asks for confirmation, then forgets the path and leaves the file on disk. Removing the default selects the first remaining entry. Test starts a separate child for a bounded UCI handshake, reports the program's name and author when available, and reaps it without starting a search.

The Engines page offers Stockfish and Leela Chess Zero from their official GitHub releases. The desktop selects reviewed packages by operating system and architecture. Stockfish selects CPU instructions at startup. Lc0 on Windows x64 offers oneDNN by default and an explicit CUDA 12 choice. For managed Lc0 builds the bundled network is the default WeightsFile. An explicit setting takes precedence. The player can request stable release metadata directly from GitHub. This check can report new tags but cannot authorize a download. The view sends a project and build identifier, never a URL or checksum. To update the catalog, keep the previous package records for registered copies and set the current version to the reviewed release.

Rust uses ureq with platform TLS roots and allows one HTTPS redirect to GitHub's release asset host. The installer streams the archive to a temporary file and checks the exact size and SHA-256. After checking the archive it takes publication permission, then uses zip or flate2 and tar to read only named files into a private staging directory. The catalog pins each file's size and digest, including the Lc0 network and libraries. It never runs an installation script. The installer verifies the complete directory and checks UCI before registering the engine under engines/releases. An update replaces the entry in place, preserving inventory order. Remove leaves the files available for a verified retry. Test, Settings and analysis recheck compatibility and integrity before launching a catalog program.

Settings queries only the selected registered program. Saving validates the choices against a fresh handshake and atomically replaces that path's overrides in the profile's engine-settings.json file under the inventory lock. On the next analysis start, the engine checks those values against the running executable before sending them. Buttons and protocol controls stay out of the catalog. The pane still owns the line count.

Each local engine tile owns one run on its board. The tile number scopes generation checks, stops and variation insertion. The toolbar opens or starts the current default and closes its corresponding tile on the next press. Changing the default leaves other runs alone. Additional copies opened through Engine options stay independent of the toolbar. Its options menu uses the inventory and settings dialog of the Engines page. Choosing a default engine or changing settings applies at the next start. While the engine runs, the view polls through the typed request. Opening the engine tile explicitly starts local analysis when a local engine is preferred. When Lichess Cloud is preferred, the toolbar stops a running local search first, leaving permitted cloud updates intact. Otherwise it reveals cloud consent controls or stops automatic updates. A workspace revealed by Compare or Split leaves idle engine faces waiting for an explicit start. The view remembers the requested number of lines across boards while the app runs, starting at two. Each poll carries that count. The engine limits it to the program's maximum or five, whichever is smaller, and returns both the effective count and the limit.

Each answer identifies the game, its position revision and the search. The engine reports its UCI name or falls back to the executable name. Depth and nodes per second stay optional and reset with the lines on each new search, so a late answer cannot describe the wrong position. Sending unsolicited updates would change the one-request, one-answer contract. Revisit polling if delivering analysis to an active board measurably delays play or navigation.

### One client for outgoing connections to chess sites

Selecting Lichess Masters or Lichess Online in a database tile requests position totals, continuations and a bounded sample of game headers through the connected account. Masters uses inclusive years. Online combines inclusive months with selected time controls and average rating groups. The tile keeps separate filters for each source across single and comparison views. Rust validates them before accessing the account and sends them together in one lookup. A comparison that includes Lichess uses position totals for move shares and marks unreported moves. Game lists stay separate because the sample cannot be paged or merged into the local result count. New boards never inherit an online selection.

Explorer tiles share a request queue. Replies belong to the requested source, filters and board revision. Playing a suggested move checks that revision against the open game. Opening an example downloads one finished standard game, finds the first matching main-line position before a move, and checks the account and board again before inserting the copy. Previous and Next keep the original position for local replay even if the player closes the source board. Network access stays outside the games lock.

Lichess Cloud is a built-in analysis source, separate from the UCI inventory. The view stores only the source preference in local storage. Choosing Cloud preserves the local default and never starts a lookup. Startup, updates, opening a board and local analysis alone send no positions.

The desktop engine tile sends only the displayed standard position and a five-line limit to Lichess, without a grant. A click authorizes one lookup. Explicit consent to automatic updates instead authorizes this position and subsequent settled positions on that board while enabled. Consent ends on stop, closing the face or restarting. The view debounces navigation, serializes lookups across boards and cancels unsent work on disable or position change. It ignores late results while a dispatched request finishes under the ten-second HTTP timeout. The online crate keeps a bounded in-memory cache of hits and misses and declines overlapping or closely spaced requests. The app replays each complete line and displays stored scores from White's perspective. Only lines returned for that game and position revision can enter the notation. Local engine runs, line counts and preferences are independent.

The CLI and desktop both open public Lichess links through `zobrist-online`. The crate owns the provider's HTTPS address, request limits, and cooldown. It uses `reqwest` (MIT OR Apache-2.0) with native TLS and returns game types from `zobrist-core`. Keeping this code in each interface would duplicate the request rules. Putting it in `core` would give the chess model an I/O dependency.

For a player download, `online` uses `time` to convert the selected UTC dates and `serde_json` to extract the PGN from each export record. Its dependency on `store` lets both interfaces call one operation that publishes the entire batch or reports a refusal. The PGN keeps its variant tags and annotations, and the local destination path stays on the device. After the export is complete, the batch uses the same staged write as other PGN saves. A desktop caller can supply its history folder and receive a capture warning. The CLI supplies no history folder.

For Lichess sign-in, `online` creates a PKCE challenge and binds a temporary listener on the loopback interface. It checks the callback path and state before exchanging the code and reading the account. The same HTTP client serializes these operations and grant withdrawal with other site requests. It disables redirects. The grant stays in Rust and goes only to account and withdrawal endpoints, explorer lookups and Masters PGN requests. Public Online game exports receive no grant.

Future connections to chess sites belong in this crate. Revisit the client choice if a provider requires a transport it cannot support.

### An own file format for the game store

`store` keeps a database in one file of its own format. Version 1 stores a single immutable segment with checksums. It groups data by column, with fixed-width fields for the game list, dictionaries for names, the main lines as one compact stream of moves, and everything else a game holds beside them. Appending a game replaces the file with a verified longer segment.

Numbered pages, late-game reads and main-line searches build shared indexes in memory on demand. Header filters and nontrivial ordering still scan the headers. The first position search validates every main line and builds a candidate filter. Home-pawn signatures and an optional Bloom filter can exclude games, but a hit always requires legal replay and full position equality. Candidate bytes are capped at 64 MiB per indexed source. Games beyond that budget are scanned. Dictionaries and verified offsets use additional memory. No index file or format migration is required.

The desktop retains up to four recently verified files. A comparison keeps the first four sources eligible for reuse and opens any remaining sources for that request alone. The Windows app uses the already locked same-file crate to identify the actual file handle. It denies in-place writes while a handle is in use, but permits replacement. A new identity, changed metadata or changed footer invalidates a cached handle. A handle older than fifteen minutes is verified again at the next access. Removing a registration evicts its cache entry.

`store` owns the format and its version number, and a reader verifies the checksums before it trusts a segment. PGN stays the exchange format. After the first release, a change of the format needs a reader for the old version or a migration.

Revisit persistent indexes if first-use measurements justify a versioned extension to the file format.

### Personal PGN files on the desktop

Files keeps references to PGN files and folders. A player can keep a repertoire in one folder and tournament games in another, close the app, and find both again on the next start. Opening a PGN keeps it in place. Saving an edit writes to that same file. The app stores the paths in files.json in its local data directory, which Tauri resolves with `app_local_data_dir()` for `io.github.echo8134.zobrist.nightly`.

The app keeps a verified copy of that list in files.last-good.json. If the live list becomes unreadable, the player can recover it from Files. Recovery preserves the damaged bytes under a fresh name before replacing the list. It only changes collection metadata.

The personal build in `ops/desktop.mjs` verifies the embedded Nightly identifier before publishing a local copy. It keeps existing registrations, history, credentials, engine files and window preferences in place. Named tests use a separate namespace. The private library-folder.json records an optional absolute destination. The personal default is Zobrist in the operating system's Documents directory. The app creates Games, Databases, Repertoires, Analyses, Exports and Backups only when used. New PGNs prefer the selected folder over Games. New native files use Databases and explicit backups use Backups. An unavailable root leaves the choice intact and the native dialog usable.

Settings lists earlier sibling profiles on request. Only Nightly can import the original profile or its Nightly previews. A named test has an equivalent private family. Imports take the source app lock, validate registrations without touching the referenced files, and publish additive changes under the destination collection locks. A retry completes interrupted publications. Existing values win conflicts. Personal settings, engine registrations, history and sessions remain in the owning profile. Reviewing an account requires a separate action. Rust retains the chosen path and grant file digest for confirmation, rechecks both under lock, refuses a pending sign-in or occupied destination, and publishes only the selected grant. The source retains its grant. Revocation affects both copies.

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
