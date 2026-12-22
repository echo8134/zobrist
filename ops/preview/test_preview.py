"""Exercise the built CLI, web server and offline snapshot commands on loopback."""

import hashlib
import http.client
import json
import os
import secrets
import socket
import subprocess
import sys
import tempfile
import time
import unittest
from contextlib import contextmanager
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
BUILD = Path(os.environ.get("CARGO_TARGET_DIR", ROOT / "target")).resolve() / "debug"
WEB = ROOT / "target" / "web"
SNAPSHOT = Path(__file__).with_name("snapshot.py")
HOST = "127.0.0.1"


def binary(name):
    return BUILD / (name + ".exe" if os.name == "nt" else name)


def request(port, path, code=None, method="GET", body=None):
    connection = http.client.HTTPConnection(HOST, port, timeout=5)
    headers = {"Authorization": f"Bearer {code}"} if code else {}
    if body is not None:
        headers["Content-Type"] = "application/json"
        body = json.dumps(body)
    try:
        connection.request(method, path, body, headers)
        response = connection.getresponse()
        return response.status, response.headers, response.read()
    finally:
        connection.close()


@contextmanager
def serve(state):
    with socket.socket() as reservation:
        reservation.bind((HOST, 0))
        port = reservation.getsockname()[1]
    if port == 8134:
        raise RuntimeError("Reserved staging port")
    environment = os.environ.copy()
    environment.pop("ZOBRIST_SENTRY_WEB_DSN", None)
    environment.pop("ZOBRIST_SENTRY_SERVER_DSN", None)
    command = [binary("zobrist-server"), "--config", state / "preview.json",
               "--port", str(port), "--web", WEB]
    with subprocess.Popen(command, env=environment, stdout=subprocess.DEVNULL,
                          stderr=subprocess.DEVNULL) as server:
        try:
            for _ in range(100):
                if server.poll() is not None:
                    raise RuntimeError("Preview exited during startup")
                try:
                    status, _, page = request(port, "/")
                except ConnectionRefusedError:
                    time.sleep(0.05)
                    continue
                if status != 200 or page != (WEB / "web.html").read_bytes():
                    raise RuntimeError("Unexpected web entry")
                yield port
                return
            raise RuntimeError("Preview did not start")
        finally:
            if server.poll() is None:
                server.terminate()


class Preview(unittest.TestCase):
    def snapshot(self, action, source, destination, success=True):
        result = subprocess.run([sys.executable, "-I", SNAPSHOT, action, source, destination],
                                capture_output=True, timeout=20)
        self.assertEqual(result.returncode, 0 if success else 1)

    def test_move(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        root = Path(temporary.name)
        state = root / "state"
        backup = root / "backup"
        restored = root / "restored"
        (state / "references").mkdir(parents=True)
        (state / "preview.json.analyses").mkdir()
        settings = {"collections": [], "users": []}
        for name, move in (("shared", "e4"), ("limited", "d4")):
            path = f"references/{name}.zobrist"
            pgn = root / "sample.pgn"
            pgn.write_text(f'[Result "*"]\n\n1. {move} *\n', encoding="ascii")
            subprocess.run([binary("zobrist"), "database", "create", pgn, state / path],
                           check=True, capture_output=True, timeout=20)
            settings["collections"].append({"id": name, "name": name, "path": path})
        first, second = secrets.token_hex(32), secrets.token_hex(32)
        for name, code, grants in (("first", first, ["shared", "limited"]),
                                   ("second", second, ["shared"])):
            settings["users"].append({
                "id": name, "name": name, "collections": grants,
                "codeSha256": hashlib.sha256(code.encode()).hexdigest(),
            })
        config = state / "preview.json"
        config.write_text(json.dumps(settings), encoding="utf-8")
        analyses = "/api/analyses"
        original = {"title": "First", "pgn": "1. e4 *"}
        change = {"title": "Next", "pgn": "1. d4 *", "version": 1}
        with serve(state) as port:
            self.assertEqual(request(port, "/api/me")[0], 401)
            self.assertFalse(json.loads(request(port, "/auth/session")[2])["google"])
            status, headers, account = request(port, "/api/me", first)
            self.assertEqual(status, 200)
            self.assertEqual(json.loads(account)["id"], "first")
            self.assertNotIn("x-zobrist-web-errors", headers)
            status, _, created = request(port, analyses, first, "POST", original)
            self.assertEqual(status, 200)
            item = analyses + "/" + json.loads(created)["id"]
            self.assertEqual(request(port, item, first, "PUT", change)[0], 200)

        self.snapshot("save", state, backup)
        self.snapshot("save", state, backup, success=False)
        self.snapshot("restore", backup, state, success=False)
        self.snapshot("restore", backup, restored)
        state.rename(root / "offline")
        with serve(restored) as port:
            for code in (first, second):
                response = request(port, "/api/collections/shared/position", code)
                self.assertEqual(json.loads(response[2])["moves"][0]["san"], "e4")
            game = "/api/collections/limited/games/1"
            self.assertEqual(request(port, game, first)[0], 200)
            self.assertEqual(request(port, game, second)[0], 404)
            self.assertEqual(request(port, item, second)[0], 404)
            self.assertEqual(request(port, item + "/versions/1", first)[2], created)
            latest = json.loads(request(port, item, first)[2])
            self.assertEqual((latest["version"], latest["pgn"]), (2, "1. d4 *"))
            self.assertEqual(request(port, item, first, "PUT", change)[0], 409)
            original["version"] = 2
            updated = request(port, item, first, "PUT", original)
            self.assertEqual(json.loads(updated[2])["version"], 3)

        with (backup / "preview.tar").open("ab") as archive:
            archive.write(b"damage")
        self.snapshot("restore", backup, root / "invalid", success=False)
        self.assertFalse((root / "invalid").exists())
        settings["collections"][0]["path"] = "../outside.zobrist"
        (restored / "preview.json").write_text(json.dumps(settings), encoding="utf-8")
        self.snapshot("save", restored, root / "incomplete", success=False)


if __name__ == "__main__":
    unittest.main()
