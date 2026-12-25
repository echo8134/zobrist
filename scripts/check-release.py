#!/usr/bin/env python3
"""Starts the app from a release file, closes its window and checks that it saved its boards.

Usage: scripts/check-release.py CONFIG FILE PICTURE, on the system that FILE is for. CONFIG is the
Tauri configuration that names the app. The script writes a screenshot of the started app to
PICTURE. The app writes boards.json only when its page has loaded, asked Rust for the boards and
answered the request to close, so the file shows that both halves of the app work. Use it on a CI
runner alone, because it installs the app and needs an empty profile. Linux needs a display with a
window manager, wmctrl and ImageMagick.
"""

import json
import os
import pathlib
import platform
import subprocess
import sys
import time

CONFIG = json.loads(pathlib.Path(sys.argv[1]).read_text())
NAME = CONFIG["productName"]
PROGRAM = CONFIG.get("mainBinaryName", "zobrist-app")
START_SECONDS = 30
CLOSE_SECONDS = 30


def run(*command):
    subprocess.run(command, check=True)


def powershell(script):
    run("powershell", "-NoProfile", "-Command", f"$ErrorActionPreference = 'Stop'; {script}")


def linux(file, picture):
    file.chmod(0o755)
    # The runner has no FUSE to mount the file.
    app = subprocess.Popen([file, "--appimage-extract-and-run"])
    yield app
    run("import", "-window", "root", picture)
    run("wmctrl", "-F", "-c", NAME)


def mac(file, picture):
    volume = pathlib.Path("/tmp/zobrist-release")
    run("hdiutil", "attach", file, "-nobrowse", "-mountpoint", volume)
    bundle = pathlib.Path("/Applications", f"{NAME}.app")
    run("cp", "-R", volume / bundle.name, bundle)
    run("hdiutil", "detach", volume)
    run("codesign", "--verify", "--deep", "--strict", bundle)
    # Without -W, open returns before the app ends.
    app = subprocess.Popen(["open", "-W", bundle])
    yield app
    run("screencapture", "-x", picture)
    run("osascript", "-e", f'tell application "{NAME}" to activate',
        "-e", 'tell application "System Events" to keystroke "q" using command down')


def windows(file, picture):
    run(file, "/S")
    program = pathlib.Path(os.environ["LOCALAPPDATA"], NAME, f"{PROGRAM}.exe")
    app = subprocess.Popen([program])
    yield app
    powershell(
        "Add-Type -AssemblyName System.Windows.Forms, System.Drawing;"
        "$area = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds;"
        "$image = New-Object System.Drawing.Bitmap $area.Width, $area.Height;"
        "$canvas = [System.Drawing.Graphics]::FromImage($image);"
        "$canvas.CopyFromScreen($area.Location, [System.Drawing.Point]::Empty, $area.Size);"
        f"$image.Save('{picture}')"
    )
    powershell(f"if (-not (Get-Process -Id {app.pid}).CloseMainWindow()) {{ throw 'No window' }}")


def main():
    file, picture = (pathlib.Path(argument).resolve() for argument in sys.argv[2:])
    start, data = {
        "Linux": (linux, pathlib.Path.home() / ".local/share"),
        "Darwin": (mac, pathlib.Path.home() / "Library/Application Support"),
        "Windows": (windows, pathlib.Path(os.environ.get("LOCALAPPDATA", ""))),
    }[platform.system()]
    boards = data / CONFIG["identifier"] / "boards.json"
    if boards.exists():
        sys.exit(f"check-release: {boards} exists already, so this is not an empty profile")

    steps = start(file, picture)
    app = next(steps)
    time.sleep(START_SECONDS)
    if app.poll() is not None:
        sys.exit(f"check-release: the app ended by itself with {app.returncode}")
    for _ in steps:
        pass
    status = app.wait(CLOSE_SECONDS)
    if status != 0:
        sys.exit(f"check-release: the app ended with {status}")
    if not boards.exists():
        sys.exit(f"check-release: the app closed without writing {boards}")
    print("check-release: the app started, showed its page and closed")


main()
