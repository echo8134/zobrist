#!/usr/bin/env python3
"""Trial only, removed before merging. speed-trial.py null | plant NAME | history COMMIT"""
import re, subprocess, sys
from pathlib import Path
ROOT = Path(subprocess.check_output(["git", "rev-parse", "--show-toplevel"], text=True).strip())
SRC = "crates/store/src/"
EXAMPLE = "crates/store/examples/operations.rs"
PLANTS = {
    "open": ("lib.rs", "        let index = match PositionIndex::read(", "        std::hint::black_box(PositionIndex::read(&source, &state.indexes).ok());\n"),
    "search": ("query.rs", "        for (card, game) in index.cards(&numbers)?.into_iter().zip(page) {", "        std::hint::black_box(index.cards(&numbers)?);\n"),
    "filter": ("query.rs", "            player.as_ref().is_none_or(|name| {", "            std::hint::black_box(row.white.to_lowercase());\n"),
    "flush": ("writer.rs", "        self.source.write(&self.waiting, start)?;", "        self.source.file.sync_all()?;\n"),
    "batch": ("compose.rs", "            seen = addition.earlier.known_keys(key, &wanted, &task)?;", "            std::hint::black_box(addition.earlier.known_keys(key, &wanted, &task)?);\n"),
    "import": ("writer.rs", "        let growth = self.growth.as_mut().ok_or_else(failed_push)?;", "        std::hint::black_box(game.clone());\n"),
    "names": ("names.rs", "                    count(tallies, row, query.kind);", "                    std::hint::black_box(row.white.to_lowercase());\n"),
    "save": ("compose.rs", "    let number = addition.earlier.game_count() + 1;\n    addition.growth.push(game)?;", "    Database::open(&path).map_err(io::Error::other)?;\n"),
    "game": ("query.rs", "    pub fn game(&mut self, number: NonZeroU64) -> Result<Option<Game>, OpenError> {", None),
    "sort": ("query.rs", "} else if !self.sorted || ", None),
}
def git(*a, cwd=ROOT):
    return subprocess.check_output(["git", "-c", "user.name=t", "-c", "user.email=t@example.org", *a], cwd=cwd, text=True).strip()
def check(cwd, base):
    out = ROOT / "costs.json"
    subprocess.run([ROOT / "scripts/check-speed.py", "measure", base, out], cwd=cwd, check=True)
    subprocess.run([ROOT / "scripts/check-speed.py", "report", out])
def port(tree):
    text = (ROOT / EXAMPLE).read_text()
    lib, query = (tree / SRC / "lib.rs").read_text(), (tree / SRC / "query.rs").read_text()
    def cut(pattern, by=""):
        nonlocal text
        text, n = re.subn(pattern, by, text, flags=re.S)
        assert n, pattern
    if "NameKind" not in lib:
        cut(r'    \("list the players", list_players\),\n'); cut(r"Operation\); 12\]", "Operation); 11]")
        cut(r"NameColumn, NameKind, NameQuery, "); cut(r"fn list_players.*?\n}\n")
    if "GameKey" not in lib:
        cut(r"GameKey, "); cut(r"const GAME_URL.*?;\n")
        cut(r"GAME_URL,", '|game| game.tag("GameURL").map(str::to_owned),')
    if "players: Vec<String>" in query:
        cut(r'player: Some\("korvi".into\(\)\)', 'players: vec!["korvi".into()]')
        cut(r'event: Some\("open 77".into\(\)\)', 'events: vec!["open 77".into()]')
        cut(r'year: Some\("2014".into\(\)\)', "years: Some(2014..=2014)")
        cut(r'result: Some\("1/2-1/2".into\(\)\)', 'results: vec!["1/2-1/2".into()]')
    (tree / EXAMPLE).write_text(text)
match sys.argv[1:]:
    case ["null", *_]:
        check(ROOT, "HEAD")
    case ["plant", name]:
        file, anchor, extra = PLANTS[name]
        path = ROOT / SRC / file
        text = path.read_text()
        assert text.count(anchor) == 1, text.count(anchor)
        if name == "game":
            new = anchor + "\n        std::hint::black_box(self.numbered_page(NonZeroUsize::MIN, false)?);"
        elif name == "sort":
            new = "} else if !self.sorted || true || "
        else:
            new = extra + anchor
        path.write_text(text.replace(anchor, new))
        check(ROOT, "HEAD")
    case ["history", commit]:
        tree = ROOT.parent / "history"
        git("worktree", "add", "--detach", str(tree), commit + "^")
        port(tree); git("add", "-A", cwd=tree); git("commit", "-qm", "base", cwd=tree)
        base = git("rev-parse", "HEAD", cwd=tree)
        git("checkout", "-q", commit, cwd=tree)
        port(tree)
        print(git("log", "-1", "--format=%s", cwd=tree), flush=True)
        check(tree, base)
