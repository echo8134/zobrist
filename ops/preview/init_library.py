"""Create a new preview directory with one empty database per catalog collection."""

import argparse
import json
import os
import re
import shutil
import subprocess
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
BUILD = Path(os.environ.get("CARGO_TARGET_DIR", ROOT / "target")).resolve() / "debug"
CLI = BUILD / ("zobrist.exe" if os.name == "nt" else "zobrist")


def read_catalog(path):
    catalog = json.loads(path.read_bytes())
    if not isinstance(catalog, dict) or set(catalog) != {"collections", "users"} or catalog["users"] != []:
        raise ValueError("Expected collections and an empty user list")
    if not isinstance(catalog["collections"], list):
        raise ValueError("Expected a list of collections")
    for collection in catalog["collections"]:
        if not isinstance(collection, dict):
            raise ValueError("Expected a collection object")
        required = {"id", "name", "path"}
        if not required <= collection.keys() <= required | {"description"}:
            raise ValueError("Unexpected collection members")
        if not all(isinstance(value, str) for value in collection.values()):
            raise ValueError("Expected text")
        if not re.fullmatch(r"[A-Za-z0-9_-]+", collection["id"]):
            raise ValueError("Invalid collection ID")
        if not re.fullmatch(r"references/[A-Za-z0-9_-]+\.zobrist", collection["path"]):
            raise ValueError("Non-portable collection path")
    for member in ("id", "path"):
        values = {collection[member].lower() for collection in catalog["collections"]}
        if len(values) != len(catalog["collections"]):
            raise ValueError("Duplicate collection ID or path")
    return catalog


def fill(state, catalog):
    (state / "references").mkdir()
    (state / "preview.json.analyses").mkdir()
    empty = state / "empty.pgn"
    empty.touch(exist_ok=False)
    for collection in catalog["collections"]:
        subprocess.run([CLI, "database", "create", empty, state / collection["path"]],
                       check=True, stdout=subprocess.DEVNULL, timeout=60)
    empty.unlink()
    # The configuration comes last, so an interrupted run leaves nothing a server can start from.
    text = json.dumps(catalog, indent=2, ensure_ascii=False) + "\n"
    (state / "preview.json").write_text(text, encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("destination", type=Path, help="must be new")
    parser.add_argument("--catalog", type=Path, default=Path(__file__).with_name("library.json"),
                        help="collections to create, by default the starter catalog")
    arguments = parser.parse_args()
    try:
        catalog = read_catalog(arguments.catalog)
        arguments.destination.mkdir(mode=0o700)
    except FileExistsError:
        parser.exit(1, "Destination already exists. Choose a new directory.\n")
    except (OSError, ValueError) as error:
        parser.exit(1, "Nothing was created. Check the catalog and the destination's parent. "
                       f"{error}\n")
    try:
        fill(arguments.destination, catalog)
    except (OSError, subprocess.SubprocessError):
        shutil.rmtree(arguments.destination)
        parser.exit(1, "Setup failed and the new directory was removed. "
                       "Build the CLI and check permissions and space.\n")
