// Build a named local executable without starting it or updating an installation.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, renameSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const [mode, name, ...extra] = process.argv.slice(2);
const personal = mode === "personal" && name === undefined;
if (!personal && (mode !== "test" || !name || !/^[a-z][a-z0-9-]{0,40}$/.test(name) || extra.length)) {
  throw new Error("Use node ops/desktop.mjs personal or node ops/desktop.mjs test NAME");
}
const config = JSON.parse(readFileSync(join(root, "crates/app/tauri.conf.json"), "utf8"));
if (process.env.TAURI_CONFIG !== undefined || config.app.appDirectoriesOverride !== undefined || config.identifier !== "io.github.echo8134.zobrist.nightly") {
  throw new Error("Clear TAURI_CONFIG and check the Nightly identifier before building.");
}
const identifier = personal ? config.identifier : `io.github.echo8134.zobrist-test.${name}.nightly`;
const windows = process.platform === "win32";
const options = { cwd: root, stdio: "inherit" };
execFileSync(windows ? "cmd.exe" : "pnpm",
  [...(windows ? ["/d", "/c", "pnpm.cmd"] : []), "--dir", "crates/app/view", "run", "build"], options);
const env = { ...process.env };
if (!personal) {
  env.TAURI_CONFIG = JSON.stringify({
    identifier,
    productName: `Zobrist Test ${name}`,
    app: { windows: config.app.windows.map(window => ({ ...window, title: `Zobrist Test ${name}` })) },
  });
}
// The gate may concurrently build a WebDriver executable with the Nightly ID.
const build = join(root, "target", "desktop-build");
execFileSync("cargo", ["build", "--locked", "-p", "zobrist-app", "--target-dir", build], { ...options, env });
const directory = join(root, "target", "desktop", identifier);
mkdirSync(directory, { recursive: true });
const suffix = windows ? ".exe" : "";
// Preserve the unbundled Unix process name for existing webview preferences.
const program = personal ? (windows ? "Zobrist" : "zobrist-app") : `Zobrist-Test-${name}`;
const output = join(directory, program + suffix);
const staged = join(directory, `build-${process.pid}${suffix}`);
copyFileSync(join(build, "debug", `zobrist-app${suffix}`), staged);
try {
  const embedded = execFileSync(staged, ["--profile-id"], { encoding: "utf8" }).trim();
  if (embedded !== identifier) throw new Error("Unexpected desktop profile. Build again.");
  renameSync(staged, output);
} catch (error) {
  unlinkSync(staged);
  throw error;
}
console.log(identifier, output);
