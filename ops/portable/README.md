# Portable private rehearsal

One Linux container serves the built web page and the Rust API. The server
must support `--bind` and `--public-origin`. Only the container listens on
`0.0.0.0:8134`. Docker publishes HTTP on **127.0.0.1:18134** on the host.
Use an isolated host, a current Docker Engine with BuildKit and Compose v2,
and an unprivileged user with access to the local Docker socket.

Caddy stays separate on `apps`. This trial needs no proxy, DNS changes, TLS
keys, real accounts or remote access. The example HTTPS address is fictitious.
A future private HTTPS proxy would have to reach the upstream on its own host,
preserve the external Host including any non-default port, and pass Origin
unchanged. Set `ZOBRIST_PUBLIC_ORIGIN` to that exact HTTPS origin without a
path or trailing slash. Loopback on another machine cannot reach this port.

## Start with a synthetic game

Use Bash at the repository root. Building needs the pinned Rust toolchain for
the host CLI, base images and access to the package registries. The image
build uses the allowlist in [Dockerfile.dockerignore](Dockerfile.dockerignore).
Keep all data outside the checkout. Use a fresh directory on a local disk.

```sh
umask 077
trial=$(mktemp -d "$HOME/zobrist-trial.XXXXXXXX")
export ZOBRIST_DATA="$trial/data"
export ZOBRIST_UID="$(id -u)" ZOBRIST_GID="$(id -g)"
export ZOBRIST_PUBLIC_ORIGIN=https://chess.example.invalid:9443
export ZOBRIST_PORT=18134
mkdir -p "$ZOBRIST_DATA/references" "$ZOBRIST_DATA/preview.json.analyses"
cp ops/portable/preview.example.json "$ZOBRIST_DATA/preview.json"
printf '[Result "*"]\n\n1. e4 *\n' > "$trial/sample.pgn"
cargo build --locked -j 2 -p zobrist-cli
"${CARGO_TARGET_DIR:-target}/debug/zobrist" database create \
  "$trial/sample.pgn" "$ZOBRIST_DATA/references/sample.zobrist"

compose=(docker --host unix:///var/run/docker.sock compose --env-file /dev/null
         -p zobrist-trial -f ops/portable/compose.yaml)
"${compose[@]}" config --quiet
"${compose[@]}" build
"${compose[@]}" up -d --no-build
"${compose[@]}" port server 8134
```

Check for `127.0.0.1:18134`. Simulate the upstream request without following
redirects or contacting the example host. Expect 200 on the page and 401 on
the private API. The sample hash is a placeholder with no supplied code.

```sh
for path in / /api/me; do
  curl --noproxy '*' -sS -o /dev/null -w '%{http_code}\n' \
    -H 'Host: chess.example.invalid:9443' "http://127.0.0.1:$ZOBRIST_PORT$path"
done
"${compose[@]}" down
```

## Check restart and relocation

With Python 3.12+, the host CLI and the local image from above, run
`python3 -I ops/portable/test_portable.py --compose`. This starts disposable
Compose projects through the local Linux socket `/var/run/docker.sock` and
uses temporary loopback ports. It neither builds nor pulls an image.

For the same HTTP and storage checks **without Docker**, build the CLI, server
and web entry from the same checkout with the project's pinned tools.

```sh
cargo build --locked -j 2 -p zobrist-cli -p zobrist-server
pnpm --dir crates/app/view install --frozen-lockfile
pnpm --dir crates/app/view run build:web
python3 -I ops/portable/test_portable.py --native
```

Both modes generate an ephemeral test code and a sample database, read the
web assets and game, save two versions, stop and start again, then restore a
snapshot with the original directory offline. They read both versions, check
for a stale save and write version three. Neither mode exercises TLS, Caddy
or a real identity provider. The native run cannot verify an image, Docker
mounts or port publishing.

## Move a stopped copy

1. Save drafts, stop the one writer with `"${compose[@]}" down` and freeze all
   changes to the data. Record the revision, image ID and environment above.
2. Follow the [offline snapshot procedure](../preview/README.md#back-up-restore-and-relocate)
   using `$ZOBRIST_DATA` as the source. Keep the whole configuration and
   `references/` (read-only in the container) together with the writable
   `preview.json.analyses/`. Keep file names, relative paths and user IDs.
   Assign a fresh collection ID if game numbering changes.
3. Restore into a new private directory on the destination. Use the same
   user ownership or adjust it for the target UID and GID. Set
   `ZOBRIST_DATA` to the new absolute path. Use the same Compose file and
   verified image (`docker image save` and `docker image load` for a matching
   CPU architecture). Repeat the startup checks with `up -d --no-build`.
4. Keep the original stopped. Check the game and history before allowing
   writes. To roll back before the first write, stop the target and restart
   the source. After a write, preserve the target and reconcile it first.
