import hashlib, os, pathlib, subprocess, sys, time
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

def tasks():
    out = subprocess.run(["tasklist", "/fo", "csv", "/nh"], capture_output=True, text=True).stdout
    return [l.split('"')[1] for l in out.splitlines() if "Un" in l.split('"')[1][:3] and "Un_" in l]

subprocess.run([installer, "/S"], check=True)
good = state()
print("good", good, flush=True)
ways = {
    "quoted": lambda: subprocess.run([remove, "/S", f"_?={folder}"], check=True),
    "in place": lambda: subprocess.run(f'"{remove}" /S _?={folder}', check=True),
    "overwrite": lambda: None,
}
for way, uninstall in ways.items():
    bad = 0
    for turn in range(30):
        begin = time.time()
        uninstall()
        removed, left, running = time.time() - begin, state(), tasks()
        code = subprocess.run([installer, "/S"]).returncode
        installed = state()
        try:
            app = subprocess.Popen([program])
            started = "started"
        except OSError as error:
            app, started = None, repr(error)
        time.sleep(3)
        later = state()
        ended = app.poll() if app else None
        wrong = started != "started" or installed != good or later != good or ended is not None
        bad += wrong
        if wrong or turn == 0:
            print(way, turn, f"uninstall {removed:.2f}s left={left} running={running} code={code} "
                  f"installed={installed} {started} later={later} ended={ended}", flush=True)
        if app and app.poll() is None:
            app.kill()
            app.wait()
        time.sleep(1)
        if later != good:
            subprocess.run([installer, "/S"])
    print("RESULT", way, f"{bad} of 30 wrong", flush=True)
