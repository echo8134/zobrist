import collections, hashlib, os, pathlib, subprocess, sys, time
installer = pathlib.Path(sys.argv[1]).resolve()
folder = pathlib.Path(os.environ["LOCALAPPDATA"], "Zobrist Nightly")
program = folder / "zobrist-app.exe"
remove = folder / "uninstall.exe"

def state():
    try:
        data = program.read_bytes()
        return f"{len(data)}:{hashlib.sha256(data).hexdigest()[:8]}"
    except OSError as error:
        return type(error).__name__

subprocess.run([installer, "/S"], check=True)
good = state()
print("good", good, flush=True)
ways = {
    "quoted": lambda: subprocess.run([remove, "/S", f"_?={folder}"], check=True),
    "in place": lambda: subprocess.run(f'"{remove}" /S _?={folder}', check=True),
    "overwrite": lambda: None,
}
for way, uninstall in ways.items():
    seen = collections.Counter()
    for turn in range(120):
        # Nothing runs between the two commands but a pause of 0 to 0.29 seconds.
        pause = turn % 30 / 100
        uninstall()
        if pause:
            time.sleep(pause)
        code = subprocess.run([installer, "/S"]).returncode
        try:
            app, started = subprocess.Popen([program]), "started"
        except OSError as error:
            app, started = None, f"WinError {error.winerror}"
        installed = state()
        time.sleep(1.5)
        later = state()
        ended = app.poll() if app else None
        outcome = (f"code={code} {started} installed={'good' if installed == good else installed} "
                   f"later={'good' if later == good else later} ended={ended}")
        seen[outcome] += 1
        if seen[outcome] <= 3 and (started != "started" or installed != good or later != good or code):
            print(way, turn, f"pause={pause}", outcome, flush=True)
        if app and app.poll() is None:
            app.kill()
            app.wait()
        time.sleep(0.5)
        if state() != good:
            subprocess.run([installer, "/S"])
    for outcome, count in seen.most_common():
        print("RESULT", way, count, outcome, flush=True)
