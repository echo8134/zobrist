"""Copy a stopped preview to a private backup, or restore a trusted backup."""

import argparse
import hashlib
import json
import re
import tarfile
from pathlib import Path


def check_layout(state):
    config = state / "preview.json"
    if not config.is_file() or not (state / "preview.json.analyses").is_dir():
        raise ValueError("Missing configuration or history")
    if not (state / "references").is_dir():
        raise ValueError("Missing reference directory")
    settings = json.loads(config.read_bytes())
    for collection in settings["collections"]:
        path = collection["path"]
        if not re.fullmatch(r"references/[A-Za-z0-9_-]+\.zobrist", path):
            raise ValueError("Non-portable collection path")
        if not (state / path).is_file():
            raise ValueError("Missing reference")


def regular_entry(entry):
    if not (entry.isfile() or entry.isdir()):
        raise ValueError("Links and special files are not portable")
    return entry


def portable_entry(entry):
    # Whoever has the key could sign a wrong list of deletions.
    if entry.name == "preview.json.analyses/deletions.key":
        return None
    return regular_entry(entry)


def digest(archive):
    with archive.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def save(state, backup):
    check_layout(state)
    backup.mkdir(mode=0o700)
    archive = backup / "preview.tar"
    with tarfile.open(archive, "x") as output:
        for name in ("preview.json", "references", "preview.json.analyses"):
            output.add(state / name, arcname=name, filter=portable_entry)
    (backup / "sha256").write_text(digest(archive) + "\n", encoding="ascii")


def restore(backup, state):
    archive = backup / "preview.tar"
    if digest(archive) != (backup / "sha256").read_text(encoding="ascii").strip():
        raise ValueError("Checksum mismatch")
    state.mkdir(mode=0o700)
    with tarfile.open(archive, "r:") as source:
        for entry in source:
            source.extract(regular_entry(entry), state, filter="data")
    check_layout(state)
    # The server starts only after the deletions since the backup are repeated.
    (state / "preview.json.analyses" / "restored").touch(mode=0o600)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("save", "restore"))
    parser.add_argument("source", type=Path)
    parser.add_argument("destination", type=Path, help="must be new and outside source")
    arguments = parser.parse_args()
    try:
        if arguments.destination.resolve().is_relative_to(arguments.source.resolve()):
            parser.error("Choose a destination outside the source.")
        operation = save if arguments.action == "save" else restore
        operation(arguments.source, arguments.destination)
    except FileExistsError:
        parser.exit(1, "Destination already exists. Choose a new directory.\n")
    except (OSError, ValueError, TypeError, KeyError, tarfile.TarError):
        parser.exit(1, "Snapshot failed. Check layout, permissions, space and checksum. "
                       "Do not use a partial destination.\n")
