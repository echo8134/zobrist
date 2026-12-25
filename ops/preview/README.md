# Private preview on one Linux guest

Use synthetic data only. This is a local rehearsal. Neither listener accepts LAN,
tailnet or internet clients. Desktop use stays offline. There is no sync service.

## Choose a host

Prefer one dedicated Linux VM on Proxmox with a local persistent filesystem.
Keep applications off the hypervisor. Reuse an existing application guest only
after checking its isolation, capacity and backup coverage. Before allocating
resources, read host **and** guest charts over a normal week including peak load
and backups. Record CPU use, load per core, I/O delay, available RAM, swap
activity, free disk space and inodes, underlying pool capacity and growth.
An online tailnet peer says nothing about spare capacity.

Size the guest from a representative synthetic import. Measure startup,
first and repeated position searches, concurrent reads, peak memory and disk
latency. Without a position index the first search builds one in memory. Allow space for both old
and new collections during replacement, history growth (one full game per
version), a restore and filesystem headroom. Verify that the host still has spare
CPU and RAM at peak. Defer allocation if any of these measurements are missing.

Run one Rust process under systemd. It serves the web build and API together.
A separate Caddy process in the same guest can reach its IPv4 loopback socket.
Separate Docker bridge containers have independent loopbacks and would need a
different networking arrangement. This setup needs no container runtime,
database service or external storage subscription.

## Rehearse locally

From the repository root, use the pinned Rust, Node and pnpm versions,
`wasm-bindgen` in the version that `.github/workflows/ci.yml` pins and
Python 3.12+ with its standard library. The following commands assume Bash.
The web build always goes to `target/web`. It compiles the part that talks to
the engine to WebAssembly. A proxy that adds a Content-Security-Policy has to
allow `'wasm-unsafe-eval'` in `script-src`, or the engine cannot start.

```sh
export CARGO_TARGET_DIR="$PWD/target/preview-build"
cargo build --locked -j 2 -p zobrist-server -p zobrist-cli
pnpm --dir crates/app/view install --frozen-lockfile
pnpm --dir crates/app/view run build:web
python3 -I ops/preview/test_preview.py -v
```

The test creates disposable databases with the CLI, runs the server on
temporary loopback ports, checks the built page, saves two versions, stops the
process and runs the backup and restore commands below. With the original
directory offline, it verifies shared reads, restricted reads, private history,
conflicts and a new save. It also checks refusal to overwrite and rejection of
damaged backups. It uses no existing configuration, proxy, WorkOS or Sentry.
It does not exercise systemd, TLS, a second disk or a real identity provider.

It also creates the empty library described below, checks that a second run
and invalid catalogs write nothing, grants two disposable accounts in a copy
and checks their collections, descriptions, searches and a restored snapshot.

## Start an empty reference library

[library.json](library.json) is the starter catalog. It names five collections
and no users, so a new library grants nothing. With the CLI built as above
and the same `CARGO_TARGET_DIR`, create the library in a directory that does
not exist yet. Keep it outside the checkout.

```sh
umask 077
library=$(mktemp -d "$HOME/zobrist-library.XXXXXXXX")/state
python3 -I ops/preview/init_library.py "$library"
"$CARGO_TARGET_DIR/debug/zobrist" database info "$library/references/club.zobrist"
```

The command checks the whole catalog before it writes. It then creates
`references/` with one empty native file per collection, an empty
`preview.json.analyses/` and last `preview.json`. Each file comes from
`zobrist database create` with an empty PGN, so `database info` prints
`games: 0`. The command needs no network and starts no server. It refuses a
destination that exists and changes nothing there. If a step fails, it removes
the new directory, so no partial configuration remains. The server never
creates missing data. It refuses to start when a configured file is absent.

Start the server on loopback. Run curl in a second terminal and expect 401
because no account exists yet. Stop the server with Ctrl+C.

```sh
"$CARGO_TARGET_DIR/debug/zobrist-server" --config "$library/preview.json" \
  --port 18134 --web target/web
```

```sh
curl --noproxy '*' -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:18134/api/me
```

Grant access in the stopped library's `preview.json`, never in the catalog.
Add each account to `users` as [Guest layout and startup](#guest-layout-and-startup)
describes and list the collection IDs it may read in its `collections`.
Use synthetic accounts for a rehearsal. After a restart, `GET /api/me` with
an account's code returns the ID, name and description of each collection
granted to that account and no file path. A collection without a
`description` returns its ID and name alone. Other collections answer 404.
Back up and restore the stopped library as described below.

To extend the catalog, add an entry to `collections` in the catalog and run
the command into another new directory, or pass a copy with `--catalog FILE`.

| Member | Rule |
| --- | --- |
| `id` | Letters, digits, underscores or hyphens. Unique, and never reused for other games |
| `name` | The title players see |
| `description` | Optional. One or two sentences that say which games belong |
| `path` | A unique simple filename directly under `references/`, ending in `.zobrist` |

The catalog must keep an empty `users` list. The command never changes an
existing library. To add a collection to one, stop the server, create the
file with `zobrist database create` and add the same entry to its
`preview.json`. This setup holds no games and no import rules.

## Accounts and storage

Every account has a folder of its own under `preview.json.analyses/`. It holds
the saved analyses, `training.jsonl` with the training results that the player's
devices share and, once the account signed in through WorkOS or an
administrator changed it, `account.json` with its ID, name, email address, state
and storage limit. Email addresses are personal data, so treat the folder and
its backups accordingly. These optional members of `preview.json` decide how
accounts start:

| Member | Meaning | Default |
| --- | --- | --- |
| `administrator` in an entry of `users` | This account may use `/api/admin/accounts` | `false` |
| `administrators` in `workos` | List of WorkOS user IDs with the same right | nobody |
| `signUp` | `approval` lets a new Google or email account wait for an administrator. `open` starts it at once while the server has room | `approval` |
| `storage` | `totalBytes` for all accounts together and `accountBytes` for each plan, until an administrator changes them | 10 GiB and 1 GiB |
| `activity` | `true` lets players agree to share [what they use](#what-players-use) | `false` |

Accounts in `users` and administrators start active. Every version of an
analysis counts towards the limit, in blocks of 4,096 bytes. An account over its
limit can still open everything. The free disk space is not checked, so choose a
total that the disk and its backups can hold. The administration warns when the
disk has less room than the accounts may still fill. Feedback, the log of what
accounts use and the new collections of an update need room on top of that, so
without a warning an update can still be too large.

An administrator lists all accounts with `GET /api/admin/accounts` and decides
with `PUT /api/admin/accounts/ID`. The body is
`{"state":"active","storageBytes":1073741824}`, or the same with `blocked`. The
answer is the new list. A block takes effect at the next request and deletes
nothing. Without `storageBytes` the account follows its plan. Changes need no
restart.

`DELETE /api/admin/accounts/ID` removes a blocked account with its analyses, its
training results, its feedback, its engine hours and the entries of what it used. The
log then names only its ID. If a step fails, for example because `engine.json` is
damaged, the account stays and can be deleted again. Its files lie in
`preview.json.analyses/deleted` until they are gone, and what is left there after a
stop goes at the next start. Older backups keep what they have, until you put one
back and [repeat the deletions](#deletions-after-a-restore). An account in `users`
has to leave the configuration first, because the next start would give it access
again. The person stays known to the sign-in service, so they can sign up anew.

Every account has a plan, `free` or `plus`, which `PUT /api/admin/accounts/ID/tier`
changes with `{"tier":"plus"}`. An administrator sets what the plans include, and
the total for all accounts, on the page Accounts or with `PUT /api/admin/limits`:

```json
{"freeBytes":1073741824,"plusBytes":2147483648,"totalBytes":10737418240}
```

The server keeps the three numbers in `preview.json.analyses/limits.json`, which
replaces `storage` in `preview.json` as a whole. Every account without a limit of
its own changes with them at once and has `"byPlan":true` in the list. A limit
entered for one account stays until an administrator takes it off again. The
server refuses limits that would give all accounts together more than the total.

`POST /api/admin/accounts` with `{"email":"new@example.org","storageBytes":1073741824}`
creates an account for somebody who has not signed up yet. Without `storageBytes`
it follows the plan `free`. It is active as soon as they sign up with this
address. Until then, `DELETE /api/admin/accounts/invited/new@example.org` removes
it again.

Every active account can send feedback with `POST /api/feedback`, at most 20
messages in 24 hours. Each message is a file in the folder `feedback` of its
account and does not count towards the storage limit.

With `"anonymous":true` the message lies in `preview.json.analyses/anonymous` with a
random name and its day, and nothing says which account sent it. It arrives on the next
day, and each account can send five a day. It stays when the account is deleted.

Each message starts a case with the next number. An administrator reads all cases with
`GET /api/admin/cases` and sends `{"state":"done","notes":"Fixed in 0.6.1"}` to
`PUT /api/admin/cases/1`. The state is `new`, `inProgress`, `waitingForPlayer` or
`done`. `PUT /api/admin/cases/1/messages/ID` moves a message into that case, and
`POST /api/admin/cases` with `{"message":"ID"}` gives it a new one. The status and the
notes lie in `preview.json.analyses/cases`. When a case loses its last message, its
notes move along, or go if the account was deleted. Notes in a case that others share
stay, with a line that asks to remove what they say about the deleted player. While a
message is damaged, all notes stay. `DELETE /api/admin/cases/1/messages/ID` deletes a
message without a name, and the notes too if it was the last one of the case. A
restored backup [does not bring it back](#deletions-after-a-restore).

`GET /api/admin/log` lists who did what and when, newest first: sign-ins, decisions
about accounts, changes of the email settings and looks at
[what a player used](#what-players-use). The entries lie in
`preview.json.analyses/log`, one file per day, and go after 90 days.

`GET /api/admin/server` tells the version, the time of the last start, the memory in
use and the free space of the disk that holds the accounts.

`GET /api/admin/errors` counts what failed for players by kind, for the last 7 and the
last 90 days. The numbers lie in `preview.json.analyses/errors.json` with full hours as
times and name no account. Older days go at the start and every hour.

To get each feedback by email too, an administrator enters an address and a key
from [Resend](https://resend.com) under Administration, Email. A key with sending
access is enough. The server keeps both in `preview.json.analyses/email.json` and
sends from `no-reply@` the domain of the address, at most 50 emails a day. It needs
outgoing HTTPS to `api.resend.com`, which the unit below does not allow. Treat
backups of that folder like the key.

## Puzzle packages

With `--puzzles DIRECTORY` the server also offers ready-made puzzles, which
players download to train offline. The directory holds each package as a file
named after its SHA-256 and the list `puzzles.json`:

```json
{
  "source": "Lichess puzzle database",
  "license": "CC0",
  "packages": [
    { "id": "rating-1400-1", "formatVersion": 1, "bytes": 4900000, "sha256": "64 hexadecimal digits" }
  ]
}
```

The server reads `bytes` and `sha256` and passes every other member on to the
app. It refuses to start when a file is missing or has another size, but it does
not compare the SHA-256. Give a changed package a new file instead of writing
into the old one, and restart the server after a change of the list.

`GET /api/puzzles/packages` answers with the list.
`GET /api/puzzles/packages/SHA256` answers with a file, or with a part of it for
one `Range`. Both need an active account. An account downloads two packages at a
time and 1 GB in 24 hours. Beyond that the server answers 429 and names the
seconds to wait in `Retry-After`. The counts start again with the server.

## What players use

With `"activity": true` the server takes a log of what a player uses in an app,
such as the pages they open and the imports that fail. It takes entries only from
accounts that said yes. Tell players what the log is for before you turn this on.
Without the setting, the addresses below do not exist.

`GET /api/activity/settings` shows the answer of the account, or `null` while
there is none. `PUT` changes it:

| Body | Effect |
| --- | --- |
| `{"log":"yes","topics":true,"text":1}` | Takes entries. `text` is the version of the question that the player saw |
| `{"log":"yes","topics":false,"text":1}` | The same without the topics of questions to the Assistant. Topics from before are deleted |
| `{"log":"no","text":1}` | Takes nothing and deletes all entries of the account |

The server keeps the last 100 answers of an account with their times in
`activity.json` in the folder of the account, so you can show who agreed to what.

An app sends entries in batches with `POST /api/activity`. Every name in them
comes from a list in `crates/server/src/activity.rs`. The server skips an entry
with another name, says how many it skipped, and never stores a field that it does
not know. `DELETE /api/activity` deletes the entries of the account and keeps its
answer.

The server answers 429 with the seconds to wait in `Retry-After` while it still
stores another batch of the same account, and when the account has stored 1 MiB
that day. The entries do not count towards its storage limit.

An administrator reads the newest 1,000 entries of an account with
`GET /api/admin/accounts/ID/activity?reason=support`. The reason can also be
`error` or `abuse`. The administrators' log keeps who looked, at whom and why.

The entries lie in `preview.json.analyses/activity/`, with a folder for each day
and in it a file for each account. When it starts and once an hour, the server
deletes days older than 90 days, the oldest days while the folder exceeds 1 GiB,
and the entries and answers of blocked accounts. Your backups keep them as long as
you keep the backups. It goes on deleting after you turn the setting off, so the
last entries go within 90 days.

## Downloads for offline use

The server can offer whole collections as files. They lie in a storage service that
speaks the S3 protocol, and the server only signs links to them. To turn this on,
write the settings into `preview.json.downloads` beside the configuration, with the
same owner and mode, and restart. Without this file no download is offered. The
server reads the lists from the storage itself, so it needs outgoing HTTPS to the
endpoint, which the unit below does not allow. Snapshots leave the settings out, so
that no copy holds the key. Write them again after a restore.

```json
{
  "endpoint": "https://s3.example.com",
  "region": "eu-1",
  "bucket": "offline-games",
  "keyId": "…",
  "key": "…"
}
```

Use a key that can only read this one bucket. The server never writes to it, and
the key ID, but not the key, is part of every link. In the bucket:

- `ID.json` lists the versions of the collection with that ID, the newest first. Each
  entry has `sha256`, `date`, `bytes`, `formatVersion`, `games` and `notice`, a plain
  text about the source of the games.
- Each version is a file named after its SHA-256 in lowercase hex. Never change one.

`GET /api/collections/ID/download` answers an account that may read the collection
with the first entry. `?sha256=` asks for one version of the list and adds a link in
`url` and its end in `expiresAt`. A link works for one hour and for anyone who has it,
as often as they like. So an account gets 20 links in 24 hours. Beyond that the server
answers 429 and names the seconds to wait in `Retry-After`. The count starts again with
the server. The server cannot see how much is downloaded, so set a limit for that at the
storage service too.

To offer a new version, upload its file first and then the list. Keep the earlier
version for 7 days, so that a paused download can go on. To withdraw a download,
upload an empty list, `[]`, and delete the files. The server reads the list for every
request, so none of this needs a restart.

### Try it with placeholders

`placeholders.py` makes small databases with invented games in the current file
format, so nothing has to be converted when the format changes. One is sound, one
has a damaged file and one is described as too large for any disk. This starts a
server that offers them:

```sh
cargo build --locked -p zobrist-server -p zobrist-store --bins --examples
python3 -I ops/preview/placeholders.py make target/placeholders
python3 -I ops/preview/placeholders.py try target/placeholders --bytes-per-second 1000000
```

The last command prints the address of the server and an access code. A desktop app
connects to it with the address in `ZOBRIST_CLOUD_ORIGIN` and the code on standard
input. Run `make` again meanwhile for a newer version. `serve` in place of `try`
starts only the storage, for a server with a configuration of its own. The desktop
app keeps only whole steps of 64 MiB after a restart, so use `--games 200000` to see
it go on from there.

`python3 -I ops/preview/test_placeholders.py` takes them the whole way from the list to
a checked file. The gate runs it.

## Engine for the players

An engine can run beside the server, for the accounts that an administrator
gave time for it. One player uses it at a time. Without the program below, the
players find the engine unavailable, and everything else works.

`zobrist-engine-server` runs the engine under an account of its own, so neither
the engine nor a fault in it reaches what the server can read. The
[unit](zobrist-engine.service) limits its processor time and memory and shows it
nothing of the data on the computer. The program listens on a Unix socket, and
only its group can open that. The socket lies in a [small mount](zobrist-engine.mount)
of its own. Create the account, let the server join the group and install both
files:

```sh
useradd --system --no-create-home --shell /usr/sbin/nologin zobrist-engine
usermod --append --groups zobrist-engine zobrist
install -m 644 ops/preview/zobrist-engine.service /etc/systemd/system/
install -m 644 ops/preview/zobrist-engine.mount \
  "/etc/systemd/system/$(systemd-escape --path --suffix=mount /run/zobrist-engine)"
systemctl daemon-reload
```

Build it with `cargo build --release --locked -j 2 -p zobrist-engine-server` and
place it beside the server, with the engine as `/opt/zobrist/stockfish`. Choose
threads and memory that leave enough for the server. Raise `CPUQuota` with
`--threads`, and `MemoryMax` with `--hash`. Then start `zobrist-engine.service`
and restart the server, which joins the group only at its start.

An administrator reads the hours with `GET /api/admin/engine`.
`{"sharedSeconds":36000}` sent to `PUT /api/admin/engine` sets what all accounts
together may use in a month (UTC). Each account also has a balance, which does not
end with the month. `{"seconds":3600,"revision":1}` sent to
`POST /api/admin/engine/accounts/ID` adds an hour to it, and `seconds` below zero
takes time back. `revision` is the one last read, and it rises with every change by
an administrator. If it is another one by now, the answer is 409 and nothing changes,
so a request that arrives twice counts once. Taking back all of it takes the engine
away within 30 seconds. Both start at 0, and the log names every change.

The server keeps the balances and the used time in `preview.json.analyses/engine.json`.
If that file is damaged, nobody has the engine, and the server neither changes
nor replaces the file. If it is missing, nobody has the engine until an
administrator grants time again. A restored backup knows only the time that was
used before it, so check the balances after every restore. Read them again first
and do not repeat a change from before it, because its `revision` could match
again. A deleted account leaves the file at once. One that left the
configuration leaves it with the next change or start.

## Guest layout and startup

For a later approved trial, build `cargo build --release --locked -j 2 -p zobrist-server`
for the target Linux architecture and libraries. Pair the binary and the entire
web build from the same commit. Record the revision and artifact checksums.
Use a dedicated unprivileged `zobrist` account with no interactive login.

| Guest path | Contents and permissions |
| --- | --- |
| `/opt/zobrist/zobrist-server` and `/opt/zobrist/web/` | Replaceable release, owned by root, executable or readable by the service |
| `/var/lib/zobrist/` | Persistent local disk, root owned, group zobrist, mode 0750 |
| `preview.json` under that directory | Configuration, stable IDs, code hashes and grants, root owned, group zobrist, mode 0640 |
| `references/` | Immutable native files, same owner and group, directories 0750 and files 0640 |
| `preview.json.analyses/` | Pre-create even when empty. Owned by zobrist, directories 0700, files 0600 |

Copy the [portable configuration example](../portable/preview.example.json) and
add no `workos` member. Give each user a different access code. Generate 32 bytes
with a cryptographic random number generator and write them as 64 hex characters.
Put the hex SHA-256 digest of that text in `codeSha256`. Use a simple filename
(letters, digits, underscores or hyphens plus `.zobrist`) directly under
`references/`. Keep everything on one filesystem without links or nested mounts.
Keep codes separately in protected storage. Never put them in command arguments
or request logs. Never reuse an account ID or rename the configuration. Replace a
reference only while stopped and assign a fresh collection ID if numbering changes.
The service opens one snapshot per collection at startup.

The server refuses to start with a reference in an earlier file format. While it is
stopped, run `zobrist database upgrade FILE.zobrist` on each one. The upgrade also
writes the index that lets a search find any position without reading every game.

On an isolated guest with the paths prepared, verify the example before using it.
The unit limits persistent writes to history, unsets both Sentry variables and
discards application output. Check [systemd filesystem isolation](https://man7.org/linux/man-pages/man5/systemd.exec.5.html)
and [IP filtering support](https://man7.org/linux/man-pages/man5/systemd.resource-control.5.html)
on the target. Keep the loopback bind and deny inbound network access independently.

```sh
systemd-analyze verify ./ops/preview/zobrist-preview.service
systemd-analyze verify ./ops/preview/zobrist-engine.service
```

For a future trial, place the reviewed unit under `/etc/systemd/system/`, reload
systemd and start only this unit. Check for HTTP 200 on the built page, 401 on
the unauthenticated API and only the expected loopback sockets.

```sh
systemctl daemon-reload
systemctl start zobrist-preview.service
systemctl is-active zobrist-preview.service
curl --noproxy '*' -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:18134/
curl --noproxy '*' -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:18134/api/me
ss -lntu 'sport = :18134 or sport = :18443'
```

Keep Caddy optional. The standalone [Caddyfile](Caddyfile) binds
[IPv4 loopback](https://caddyserver.com/docs/caddyfile/directives/bind) on 18443,
uses [internal TLS](https://caddyserver.com/docs/caddyfile/directives/tls#internal)
and disables redirects, trust installation and the admin API through
[global options](https://caddyserver.com/docs/caddyfile/options). It discards logs.
Use a separate unprivileged account with private persistent Caddy storage.
Keep its CA keys outside the app backup. Use a dedicated test instance and run
`caddy validate --config ops/preview/Caddyfile --adapter caddyfile` as that account.
After approval, use `caddy run` with the same flags in the foreground. Repeat the
socket and HTTP checks over HTTPS with `curl --cacert` pointing to that instance's
verified root certificate. Stop with Ctrl+C. Never bypass certificate verification.

## Back up, restore and relocate

1. Save drafts, block new work, stop the one writer with
   `systemctl stop zobrist-preview.service` and confirm it is inactive. Pause
   reference and configuration changes as well. The tool assumes a quiescent
   source. Run it as a trusted operator with read access to the entire tree.
2. Verify that the destination medium is mounted, private, encrypted and separate
   from the host. Choose a new directory each time. The example assumes an
   existing protected backup mount and an empty recovery area on Linux.

   ```sh
   umask 077
   python3 -I ops/preview/snapshot.py save /var/lib/zobrist /mnt/backup/preview-001
   python3 -I ops/preview/snapshot.py restore /mnt/backup/preview-001 /srv/recovery/trial-001
   ```

3. Check each exit status before continuing. The archive contains the full
   configuration, references and all owners and versions under
   `preview.json.analyses/`, but not the key of the list of deletions. It is plaintext. SHA-256 detects accidental damage.
   Only restore trusted sets, since someone able to replace both files could
   also replace the checksum. Never use a partial destination. Retain multiple
   generations and an independently protected off-host copy. Start with daily
   backups and one before each release or reference change. Agree acceptable
   data loss and downtime before using real data.
4. Test the restored copy on an isolated guest with the same release and no
   other instance running. Reapply the ownership and modes above to the restored
   tree and allow the service account to traverse its parent directories.
   In a separate copy of the unit replace **every** occurrence of
   `/var/lib/zobrist` with `/srv/recovery/trial-001`. This updates
   `RequiresMountsFor`, `ExecStart` and `ReadWritePaths` together. Keep Sentry
   unset. Repeat the deletions as below, then verify and start only that test unit. Check allowed and denied reads,
   older versions and a new synthetic save, then stop the test unit.
   Repeat periodically on separate media and measure recovery time.
5. For a move, freeze writes and take a final backup. Restore a fresh copy at the
   target layout, verify the release and repeat read checks. Keep the old host
   stopped. Before accepting writes, roll back by stopping the target and
   restarting the untouched source. After new writes, preserve the target state
   and reconcile it before switching back. Never run two writers. Reissue TLS
   material for a new host and review client trust separately.

### Deletions after a restore

A backup still has what players and administrators deleted later. The server keeps a
list of these deletions in `preview.json.analyses/deletions.jsonl` for 35 days. Fetch
it often, for example every 15 minutes, and keep the newest one apart from the
backups. It names accounts only by the SHA-256 of their ID.

`snapshot.py restore` puts an empty file `restored` into `preview.json.analyses/`. If
you restore in another way, create it yourself before anything starts. The server
refuses to start with it. While it is stopped, repeat the deletions as its account:

```sh
/opt/zobrist/zobrist-server --config /srv/recovery/trial-001/preview.json \
  --repeat-deletions /mnt/backup/deletions.jsonl
```

The call prints how many accounts, messages without a name and training results it
deleted, such as `{"accounts":1,"messages":2,"training":0}`, puts the list in place and
removes `restored`. If it stops before that, run it again. For a move, use the list in
the backup itself.

A copy older than 35 days can lack deletions that the list does not have any more. The
call then changes nothing and names their numbers. What they deleted stays in the copy
if you go on with `--without FIRST-LAST`.

The server signs the list after each deletion and once an hour. The first line has its
public key, `next` for the number of the next entry and the time. To notice a list that
somebody changed, write the key down once, compare it, and check the signature in the
last line over everything before it:

```sh
head -n -1 deletions.jsonl > content
tail -n 1 deletions.jsonl | cut -d '"' -f 4 | xxd -r -p > signature
(printf '302a300506032b6570032100' && head -n 1 deletions.jsonl | cut -d '"' -f 6) \
  | xxd -r -p > key
openssl pkeyutl -verify -rawin -pubin -keyform DER -inkey key -in content -sigfile signature
```

The private key lies in `deletions.key`. Leave it out of every backup. The server makes
a new one after a restore, so its public key changes then.

## Before any remote access

The staging server requires `http://127.0.0.1:8134`, checks Host and POST Origin,
uses `http://127.0.0.1:8134/auth/callback` and expects the registered logout
destination `http://127.0.0.1:8134/`. A reverse proxy alone cannot make this
Google flow work over HTTPS. Leave the staging instance separate.

A future change must define one trusted HTTPS origin and allowed hosts, update
the application checks, callback and logout registration together, require
Secure cookies and test real browser sign-in, expiry and logout. Restrict who
can sign in and which collections they can read. Verify stable identity mapping
before changing WorkOS applications. A different client ID changes the history
namespace. Separately approve a private interface, trusted certificates,
name resolution, firewall and tailnet policy, request limits and abuse controls.
Keep the upstream on loopback. Review privacy, recovery and capacity before
opening access to other devices.
