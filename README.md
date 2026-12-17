# zobrist

A chess database for my own games, written in Rust. A personal, for-fun project.

## Name

After [Zobrist hashing](https://chessprogramming.org/Zobrist_Hashing), the trick chess programs use to give every position a number.

## Local web preview

The web preview lets two browser sessions search a shared reference collection and save private PGN analyses with version history. It listens only on 127.0.0.1. Use a disposable local configuration and test games. Keep the configuration and the private history outside the web build.

Build the web entry with `pnpm --dir crates/app/view run build:web` using the view's pinned toolchain. In a private directory, create a JSON configuration with the following shape.

```json
{
  "collections": [{"id": "club", "name": "Club games", "path": "club.zobrist"}],
  "users": [{"id": "alex", "name": "Alex", "codeSha256": "<hex digest>", "collections": ["club"]}]
}
```

Paths are relative to the configuration file. Use a different randomly generated access code for each user. Generate 32 random bytes with a cryptographic random number generator, encode them as 64 hex characters, then put the hex SHA-256 digest of that text in `codeSha256`. Keep the original text for sign-in. Do not reuse a user ID or commit any credentials.

From the repository root, run `cargo run -p zobrist-server -- --config /path/to/preview.json --port 8134 --web target/web`. Open [the local client](http://127.0.0.1:8134/), sign in and choose a reference game. **Analyze game** makes a private draft. Saving appends a version. If another device has saved a newer version, the client can save your draft as a separate copy. Restoring an old version preserves the intervening versions.

### Optional error reporting

The preview starts with reporting off. To enable it, set either or both variables in the server process before starting it. Use the public HTTPS DSNs from **Project Settings > Client Keys (DSN)** for two separate Sentry EU projects. Enable IP address scrubbing in each project. Keep the values outside the repository. No Sentry account token is needed to run the preview.

| Variable | Project | What triggers a report |
| --- | --- | --- |
| `ZOBRIST_SENTRY_WEB_DSN` | `zobrist-web` | An uncaught script error or unhandled promise rejection while the signed-in workspace is open |
| `ZOBRIST_SENTRY_SERVER_DSN` | `zobrist-server` | An HTTP 5xx response from an authenticated API request |

The browser only contacts the local server. The server sends a fixed description, platform, environment (`local`), time and random event ID. Sentry sees the server's IP during transmission. In both projects, also set the [geographic information rule](https://docs.sentry.io/security-legal-pii/scrubbing/server-side-scrubbing/#geographic-information) to `[Remove] [Anything] from [$user.geo.**]` before the first event. IP scrubbing alone leaves the inferred location in the event.

Reports omit raw errors, request data, user details, stack traces and paths. They identify the affected operation but cannot tell you the exact source line. A failed sign-in or a version conflict does not trigger a report.

In Sentry, open **Issues**, select the project and filter by `environment:local`. To stop reporting, unset the corresponding variables, restart the server and reload the browser. The desktop app does not use these settings.

## License

GPL-3.0-or-later, see `LICENSE`.
