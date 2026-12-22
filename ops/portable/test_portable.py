"""Check the upstream HTTP server across a restart and an offline move."""

import argparse
import hashlib
import http.client
import json
import os
import re
import secrets
import socket
import subprocess
import sys
import tempfile
import time
import unittest
from contextlib import contextmanager
from pathlib import Path


PACKAGE = Path(__file__).resolve().parent
ROOT = PACKAGE.parents[1]
BUILD = Path(os.environ.get("CARGO_TARGET_DIR", ROOT / "target")).resolve() / "debug"
SNAPSHOT = PACKAGE.parent / "preview" / "snapshot.py"
LOOPBACK = "127.0.0.1"
HOST = "chess.example.invalid:9443"
ORIGIN = "https://" + HOST


@contextmanager
def serve(state, port, native):
    environment = os.environ.copy()
    environment.pop("ZOBRIST_SENTRY_WEB_DSN", None)
    environment.pop("ZOBRIST_SENTRY_SERVER_DSN", None)
    if native:
        command = [BUILD / "zobrist-server", "--bind", LOOPBACK, "--port", str(port),
                   "--public-origin", ORIGIN, "--config", state / "preview.json",
                   "--web", ROOT / "target" / "web"]
        with subprocess.Popen(command, env=environment) as server:
            try:
                yield
            finally:
                server.terminate()
        return

    environment.update(ZOBRIST_DATA=str(state), ZOBRIST_PUBLIC_ORIGIN=ORIGIN,
                       ZOBRIST_PORT=str(port), ZOBRIST_UID=str(os.getuid()),
                       ZOBRIST_GID=str(os.getgid()))
    project = "zobrist-test-" + secrets.token_hex(8)
    compose = ["docker", "--host", "unix:///var/run/docker.sock", "compose",
               "--env-file", os.devnull, "--file", PACKAGE / "compose.yaml",
               "--project-name", project]
    try:
        subprocess.run([*compose, "up", "--detach", "--no-build", "--pull", "never"],
                       env=environment, check=True, timeout=60)
        published = subprocess.check_output([*compose, "port", "server", "8134"],
                                            env=environment, text=True, timeout=20)
        if published.strip() != f"{LOOPBACK}:{port}":
            raise RuntimeError(f"Unexpected published address: {published.strip()}")
        yield
    finally:
        subprocess.run([*compose, "down"], env=environment, check=True, timeout=60)


class Portable(unittest.TestCase):
    native = None

    def request(self, path, method="GET", body=None, *, status=200, host=HOST, origin=ORIGIN):
        headers = {"Host": host}
        if path.startswith("/api/") and path != "/api/me":
            headers["Authorization"] = "Bearer " + self.code
        if body is not None:
            headers.update({"Origin": origin, "Content-Type": "application/json"})
            body = json.dumps(body)
        connection = http.client.HTTPConnection(LOOPBACK, self.port, timeout=5)
        try:
            connection.request(method, path, body, headers)
            response = connection.getresponse()
            self.assertEqual(response.status, status, f"{method} {path}")
            data = response.read()
            if status == 200 and path.startswith(("/api/", "/auth/")):
                return json.loads(data)
            return data
        finally:
            connection.close()

    @contextmanager
    def start(self, state):
        with socket.socket() as reservation:
            reservation.bind((LOOPBACK, 0))
            self.port = reservation.getsockname()[1]
        with serve(state, self.port, self.native):
            for _ in range(100):
                try:
                    page = self.request("/")
                except ConnectionError:
                    time.sleep(0.1)
                    continue
                break
            else:
                self.fail("Server did not start")
            script = re.search(rb'src="(/assets/[^"]+\.js)"', page)
            self.assertIsNotNone(script)
            self.assertTrue(self.request(script[1].decode()))
            self.assertTrue(self.request("/pieces/cburnett/wN.svg"))
            self.request("/", host="other.example.invalid", status=403)
            self.request("/api/me", status=401)
            self.assertFalse(self.request("/auth/session")["google"])
            collection = "/api/collections/sample"
            self.assertEqual(self.request(collection + "/position")["moves"][0]["san"], "e4")
            self.assertEqual(self.request(collection + "/games/1")["positions"][1]["san"], "e4")
            yield

    def test_move(self):
        if self.native is None:
            self.skipTest("Choose --native or --compose")
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        root = Path(temporary.name)
        state, backup, restored = root / "state", root / "backup", root / "restored"
        (state / "references").mkdir(parents=True)
        (state / "preview.json.analyses").mkdir()
        settings = json.loads((PACKAGE / "preview.example.json").read_bytes())
        self.code = secrets.token_hex(32)
        settings["users"][0]["codeSha256"] = hashlib.sha256(self.code.encode()).hexdigest()
        (state / "preview.json").write_text(json.dumps(settings), encoding="utf-8")
        sample = root / "sample.pgn"
        sample.write_text('[Result "*"]\n\n1. e4 *\n', encoding="ascii")
        subprocess.run([BUILD / "zobrist", "database", "create", sample,
                        state / "references" / "sample.zobrist"], check=True, timeout=20)

        original = {"title": "First", "pgn": "1. e4 *"}
        change = {"title": "Second", "pgn": "1. d4 *", "version": 1}
        with self.start(state):
            self.request("/api/analyses", "POST", original,
                         origin="https://other.example.invalid", status=403)
            created = self.request("/api/analyses", "POST", original)
            item = "/api/analyses/" + created["id"]
            self.assertEqual(created["version"], 1)
            latest = self.request(item, "PUT", change)
            self.assertEqual((latest["version"], latest["pgn"]), (2, "1. d4 *"))
        with self.start(state):
            self.assertEqual(self.request(item + "/versions/1"), created)
            self.assertEqual(self.request(item), latest)

        subprocess.run([sys.executable, "-I", SNAPSHOT, "save", state, backup], check=True)
        state.rename(root / "offline")
        subprocess.run([sys.executable, "-I", SNAPSHOT, "restore", backup, restored], check=True)
        with self.start(restored):
            self.assertEqual(self.request(item + "/versions/1"), created)
            self.assertEqual(self.request(item), latest)
            self.request(item, "PUT", change, status=409)
            saved = self.request(item, "PUT", {**original, "version": 2})
            self.assertEqual((saved["version"], saved["pgn"]), (3, "1. e4 *"))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--native", action="store_true", help="use the host's debug server")
    mode.add_argument("--compose", action="store_true", help="use the local Compose image")
    Portable.native = parser.parse_args().native
    unittest.main(argv=[sys.argv[0]], verbosity=2)
