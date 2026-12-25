import collections, hashlib, os, pathlib, subprocess, sys, time
installer = pathlib.Path(sys.argv[1]).resolve()
folder = pathlib.Path(os.environ["LOCALAPPDATA"], "Zobrist Nightly")
program = folder / "zobrist-app.exe"
remove = folder / "uninstall.exe"
spare = pathlib.Path(os.environ["RUNNER_TEMP"], "uninstall.exe")

def state():
    try:
        data = program.read_bytes()
        return f"{len(data)}:{hashlib.sha256(data).hexdigest()[:8]}:zeros={data.count(0) == len(data)}"
    except OSError as error:
        return f"WinError {error.winerror}"

subprocess.run([installer, "/S"], check=True)
good = state()
spare.write_bytes(remove.read_bytes())
begin = time.time()
subprocess.run([installer, "/S"], check=True)
print("good", good, f"install takes {time.time() - begin:.2f}s", flush=True)

begin = time.time()
subprocess.run([remove, "/S", f"_?={folder}"], check=True)
returned = time.time() - begin
while program.exists() and time.time() - begin < 20:
    time.sleep(0.005)
print(f"quoted uninstaller returned after {returned:.3f}s, program gone after "
      f"{time.time() - begin:.3f}s: {not program.exists()}", flush=True)
subprocess.run([installer, "/S"], check=True)

# The uninstaller reaches the program at a moment that moves through the installation.
seen = collections.Counter()
for turn in range(300):
    offset = turn % 100 / 50
    install = subprocess.Popen([installer, "/S"])
    time.sleep(offset)
    subprocess.Popen(f'"{spare}" /S _?={folder}')
    code = install.wait()
    try:
        app, started = subprocess.Popen([program]), "started"
    except OSError as error:
        app, started = None, f"WinError {error.winerror}"
    installed = state()
    time.sleep(1.5)
    later = state()
    short = lambda found: "good" if found == good else found
    outcome = f"code={code} {started} installed={short(installed)} later={short(later)}"
    seen[outcome] += 1
    if seen[outcome] <= 4:
        print("late", turn, f"offset={offset}", outcome, flush=True)
    if app and app.poll() is None:
        app.kill()
        app.wait()
    time.sleep(0.5)
    subprocess.run([installer, "/S"])
for outcome, count in seen.most_common():
    print("RESULT", count, outcome, flush=True)
