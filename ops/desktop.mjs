import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync } from "node:fs";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const [mode, name, ...extra] = process.argv.slice(2);
const personal = mode === "personal" && name === undefined;
const demo = mode === "demo" && name === undefined;
if (!personal && !demo && (mode !== "test" || !name || !/^[a-z][a-z0-9-]{0,40}$/.test(name) || extra.length)) {
  throw new Error("Use node ops/desktop.mjs personal, demo or test NAME");
}
const config = JSON.parse(readFileSync(join(root, "crates/app/tauri.conf.json"), "utf8"));
if (process.env.TAURI_CONFIG !== undefined || config.app.appDirectoriesOverride !== undefined || config.identifier !== "io.github.echo8134.zobrist.nightly") {
  throw new Error("Clear TAURI_CONFIG and check the Nightly identifier before building.");
}
const identifier = personal ? config.identifier
  : demo ? "io.github.echo8134.zobrist-demo"
  : `io.github.echo8134.zobrist-test.${name}.nightly`;
const windows = process.platform === "win32";
const options = { cwd: root, stdio: "inherit" };
const view = "crates/app/view";
const args = [...(windows ? ["/d", "/c", "pnpm.cmd"] : []), "--dir", view];
const pnpm = windows ? "cmd.exe" : "pnpm";
if (demo) {
  const { engines } = JSON.parse(readFileSync(join(root, view, "package.json"), "utf8"));
  if (process.versions.node !== engines.node) {
    const installed = spawnSync("mise", ["where", `node@${engines.node}`], { encoding: "utf8" });
    if (installed.status !== 0) throw new Error(`Put Node.js ${engines.node} on PATH to build the demo.`);
    const bin = join(installed.stdout.trim(), windows ? "" : "bin");
    options.env = { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}` };
  }
  // Standalone pnpm can report its embedded Node instead of the one running Vite.
  const version = execFileSync("node", ["--version"], { env: options.env, encoding: "utf8" }).trim();
  if (version !== `v${engines.node}`) throw new Error(`Expected Node.js ${engines.node}, got ${version}.`);
  args.push(`--config.node-version=${engines.node}`);
  if (!existsSync(join(root, view, "node_modules/vite"))) {
    execFileSync(pnpm, [...args, "install", "--frozen-lockfile"], options);
  }
}
execFileSync(pnpm, [...args, "run", "build"], options);
const env = { ...process.env };
if (!personal) {
  const productName = demo ? "Zobrist Demo" : `Zobrist Test ${name}`;
  env.TAURI_CONFIG = JSON.stringify({
    identifier,
    productName,
    app: { windows: config.app.windows.map(window => ({ ...window, title: productName })) },
  });
}
// The gate may concurrently build a WebDriver executable with the Nightly ID.
const build = join(root, "target", "desktop-build");
execFileSync("cargo", ["build", "--locked", "-p", "zobrist-app", "--target-dir", build], { ...options, env });
const directory = join(root, "target", "desktop", identifier);
mkdirSync(directory, { recursive: true });
const suffix = windows ? ".exe" : "";
// Preserve the unbundled Unix process name for existing webview preferences.
const program = personal ? (windows ? "Zobrist" : "zobrist-app")
  : demo ? "Zobrist-Demo"
  : `Zobrist-Test-${name}`;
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
if (demo) {
  const app = spawnSync(output, [], options);
  if (app.error) throw app.error;
  process.exitCode = app.status ?? 1;
}
