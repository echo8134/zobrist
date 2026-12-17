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

## License

GPL-3.0-or-later, see `LICENSE`.
