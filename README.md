# zobrist

A chess database for my own games, written in Rust. A personal, for-fun project.

[Open your first game on Linux](first-game.md) and see how to avoid a four-move checkmate.

## Name

After [Zobrist hashing](https://chessprogramming.org/Zobrist_Hashing), the trick chess programs use to give every position a number.

## Try the desktop demo

Run `pnpm dev:demo` from the repository root with the desktop toolchain below. The command builds and starts **Zobrist Demo** in a separate profile. On first launch it imports the six PGNs in `demo/` into its own library.

Open **My games** for the annotated club game or **Opening repertoire** for the Caro-Kann Advance as White and the Alapin as Black. **Files** also lists Reference, Correspondence and Training. Run the same command again to keep working with your edits. The sample PGNs and your personal Nightly profile stay untouched.

## Personal desktop builds and test copies

Run these commands from the intended checkout with the pinned Node and pnpm versions and the Rust toolchain on PATH. The builder compiles the view and the desktop executable. It prints the verified profile and the path to launch. It does not update a running installation.

```sh
pnpm --dir crates/app/view install --frozen-lockfile
node ops/desktop.mjs personal
node ops/desktop.mjs test study
```

For normal updates, close the previous copy, run the **personal** command again and launch its printed executable. Keep the same OS user and local data location. On Linux this includes XDG_DATA_HOME. The personal ID is `io.github.echo8134.zobrist.nightly`. The app uses Local App Data on Windows, the user data directory on Linux and Application Support on macOS. Run the executable with `--profile-id` to check its embedded identifier without opening a window. An inherited TAURI_CONFIG prevents the builder from running. On PowerShell clear it in that shell with `Remove-Item Env:TAURI_CONFIG` if set. On a POSIX shell use `unset TAURI_CONFIG`. Copying or renaming an executable preserves its embedded ID.

For an independent build use **test** and a unique lowercase name starting with a letter. Reuse that name for subsequent builds of the same experiment. Each test has its own output, lock, profile and library choice. Use synthetic data there. The builder uses a separate Cargo target directory from the WebDriver suite. Launch the verified copy printed by the builder.

In **Settings → Local library**, choose a folder for new chess files. The folder button on **Files** opens it. With the default, the app creates Zobrist in your system Documents folder on first use. A disconnected custom folder stays selected. The save dialog still lets you pick another destination. Changing this choice leaves registered files in place.

To recover older data, close the source build, choose **Import from a previous profile → Find profiles** and select the source. **Import references** adds missing registrations and collection details, keeping current values on conflict. Retry after an interruption. Return to Files to see changes. To reuse a valid Lichess grant, choose **Review Lichess connection**, check the account and confirm separately. Both profiles then use the same grant and disconnecting either one revokes it. The original profiles retain their sessions, engine registrations, settings and history. Only import from builds you trust. Keep the private profile out of shared or synchronized folders.

## Optional desktop sign-in

The desktop app works offline without an account. Signing in to Zobrist leaves local boards, files and the Lichess connection on this device. It does not sync games or open web analyses.

1. Use the same WorkOS staging application and Google provider as the web preview. Add `http://127.0.0.1:*/desktop/callback` as a redirect URI and `http://127.0.0.1:*/desktop/signed-out` as a non-default sign-out URI. Keep the web defaults. WorkOS supports loopback port wildcards for [native clients](https://workos.com/docs/reference/authkit/authentication/get-authorization-url) and [sign-out](https://workos.com/docs/authkit/sessions).
2. Set `ZOBRIST_WORKOS_CLIENT_ID` in the desktop process environment to the same public client ID as the preview. No API key is needed. Leave the variable unset to hide Zobrist sign-in. Build the view with `pnpm --dir crates/app/view run build` and start the app with `cargo run -p zobrist-app --locked`.
3. Open **User** and choose **Sign in with Google**. Finish in your system browser or choose **Cancel** in the app. A pending sign-in times out after five minutes. Return to **User** to check the signed-in name.
4. Choose **Sign out** to end the local session and open WorkOS sign-out. If the browser does not return, **Stop waiting** leaves you signed out locally. Your Google account stays signed in to Google.

Restarting the app or reaching the WorkOS access token's expiry ends the local session. Sign in again to start a new one. The desktop app accepts no browser session cookies and needs no running web preview.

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

### Sign in with Google in WorkOS Staging

1. Select the staging application in WorkOS. Enable Google under Authentication. The [WorkOS test client](https://workos.com/docs/integrations/google-oauth) works without a Google Cloud project.
2. Register `http://127.0.0.1:8134/auth/callback` for sign-in and `http://127.0.0.1:8134/` as the default destination after sign-out.
3. Add a `workos` member to your local configuration alongside `users` and `collections`. Use the object below as its value. Replace the placeholder with the public WorkOS client ID for that application. Keep API keys out of the configuration.

```json
{
  "clientId": "<staging client ID>",
  "collections": ["club"]
}
```

Every Google account that signs in to this preview can read the collections you list here. Use only sample games. Leave the list empty to grant no reference access. Each account starts with a separate private history. Signing in with a matching email address or name gives no access to a test account.

4. Restart the server on port 8134. Open [the preview](http://127.0.0.1:8134/) and choose **Sign in with Google**. Save an analysis, reload the page, and check **My analyses**.
5. Choose **Sign out**. After WorkOS returns you to the preview, sign in with a test code. The Google account's analysis should be absent.

The preview warns you in the last minute of a Google session if you have unsaved changes. If the session ends, keep the original tab open. Sign in with the same Google account in the new tab, then return to the original tab and choose **Continue in this tab**. For a personal access code, sign in again in the original tab with the same account. Restarting the server also ends local sessions.

The preview keeps an unsaved draft only in the open tab's memory. Another account cannot open it. Reloading or closing the tab loses the draft. Save your changes before leaving the page or choosing **Sign out**.

**Sign out** ends the local session and redirects you to WorkOS to end its session. Your Google account stays signed in to Google. Remove the `workos` member and restart to return to access codes only.

### Optional error reporting

The preview starts with reporting off. To enable it, set either or both variables in the server process before starting it. Use the public HTTPS DSNs from **Project Settings > Client Keys (DSN)** for two separate Sentry EU projects. Enable IP address scrubbing in each project. Keep the values outside the repository. No Sentry account token is needed to run the preview.

| Variable | Project | What triggers a report |
| --- | --- | --- |
| `ZOBRIST_SENTRY_WEB_DSN` | `zobrist-web` | An uncaught script error or unhandled promise rejection while the signed-in workspace is open |
| `ZOBRIST_SENTRY_SERVER_DSN` | `zobrist-server` | An HTTP 5xx response from an authenticated API request |

The browser sends error categories only to the local server. The server sends a fixed description, platform, environment (`local`), time and random event ID. Sentry sees the server's IP during transmission. In both projects, also set the [geographic information rule](https://docs.sentry.io/security-legal-pii/scrubbing/server-side-scrubbing/#geographic-information) to `[Remove] [Anything] from [$user.geo.**]` before the first event. IP scrubbing alone leaves the inferred location in the event.

Reports omit raw errors, request data, user details, stack traces and paths. They identify the affected operation but cannot tell you the exact source line. A failed sign-in or a version conflict does not trigger a report.

In Sentry, open **Issues**, select the project and filter by `environment:local`. To stop reporting, unset the corresponding variables, restart the server and reload the browser. The desktop app does not use these settings.

## License

GPL-3.0-or-later, see `LICENSE`.
