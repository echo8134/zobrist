# Fuzzing

These targets feed damaged input to the readers of zobrist. They need [cargo-fuzz](https://github.com/rust-fuzz/cargo-fuzz) and Linux or macOS.

| Target | What it reads |
| --- | --- |
| `pgn` | Any bytes as PGN, whole and in pieces, and back from what the writer makes of them |
| `pgn_file` | A PGN file of any bytes in which one game is added, replaced or deleted |
| `archive` | Any bytes as a ZIP or Zstandard file of PGN |
| `database` | A game database with one changed part and valid checksums |
| `position_index` | A position index with a few changed bytes and valid checksums |
| `upgrade` | A game database of format version 1, 2 or 3 with one changed part and valid checksums |
| `rules` | Any text as a position in FEN and as moves in it |
| `uci` | A program that answers with any bytes as a chess engine |
| `remote` | Any bytes as a message between an app, the web server and a computer that runs an engine, and as a position that an app asks for |
| `cloud` | Any bytes as what Lichess or ChessDB answers about a position |

Run a target from this directory:

```sh
export RUSTC_BOOTSTRAP=1 TMPDIR=/dev/shm
mkdir -p corpus/pgn
cargo fuzz run --sanitizer none pgn corpus/pgn ../demo -- -max_total_time=600
```

- `RUSTC_BOOTSTRAP` lets the pinned stable compiler take the flags that cargo-fuzz passes. A nightly compiler does not need it.
- `TMPDIR` names a file system in memory, because most targets write every input to a file.
- zobrist forbids unsafe code, so the address sanitizer finds little and costs most of the speed.
- New inputs go to the first directory. The others only give a start: `../demo` for `pgn`, `../crates/store/tests/fixtures` for `database` and `upgrade`, `seeds/remote` for `remote` and `seeds/cloud` for `cloud`.
- `database` runs several times faster on one processor, for example behind `taskset -c 0`, because the store then starts no threads.
- `position_index` starts from an index of its own. Give it `-max_len=1000000`, or that index does not fit.

A target fails on a panic, on an answer that contradicts another one, on an input that takes more than ten seconds with `-timeout=10`, and on memory far beyond the size of the input. Reduce a failing input with `cargo fuzz tmin`, and turn it into a test of the crate that it broke.

If a failing input could harm someone who opens a stranger's file, do not post it. Follow the [security policy](../SECURITY.md).
