// Installs the Android app in the running emulator and plays through its first use in airplane mode.
// Usage: node e2e/phone.ts APK FOLDER. The folder takes the screenshots.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const [apk, folder] = process.argv.slice(2);
if (!apk || !folder) throw new Error("Usage: node e2e/phone.ts APK FOLDER");
mkdirSync(folder, { recursive: true });
const app = "io.github.echo8134.zobrist.nightly";
const adb = (...words: string[]) =>
  execFileSync("adb", words, { encoding: "utf8", maxBuffer: 1 << 26 }).trim();

function photograph(name: string) {
  const picture = execFileSync("adb", ["exec-out", "screencap", "-p"], {
    maxBuffer: 1 << 26,
  });
  writeFileSync(join(folder as string, `${name}.png`), picture);
}

/** Never hides the failure itself, because an emulator that hangs gives no picture. */
function photographFailure() {
  try {
    photograph("failure");
  } catch (error) {
    console.error(`There is no picture of the failure. ${String(error)}`);
  }
}

/** Reads the whole page of the app once it is open. */
let pageText: (() => Promise<string>) | undefined;

async function until<T>(
  what: string,
  read: () => Promise<T | undefined | false>,
): Promise<T> {
  let problem: unknown;
  for (let attempt = 0; attempt < 120; attempt += 1) {
    try {
      const value = await read();
      if (value) return value;
    } catch (error) {
      problem = error;
    }
    await sleep(500);
  }
  photographFailure();
  const text = await Promise.race([
    pageText?.().catch(String),
    sleep(5000, "no answer"),
  ]);
  console.error(`The page says:\n${text}`);
  throw new Error(`Waited in vain: ${what}`, { cause: problem });
}

/** Opens the app and connects to its page through the developer tools of the WebView. */
async function open() {
  adb("shell", "am", "start", "-W", "-n", `${app}/.MainActivity`);
  const address = await until("the page of the app", async () => {
    const process = adb("shell", "pidof", app);
    adb(
      "forward",
      "tcp:9333",
      `localabstract:webview_devtools_remote_${process}`,
    );
    const pages = (await (
      await fetch("http://localhost:9333/json")
    ).json()) as { url: string; webSocketDebuggerUrl: string }[];
    return pages.find(({ url }) => url.endsWith("/phone.html"))
      ?.webSocketDebuggerUrl;
  });
  const socket = new WebSocket(address);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  let last = 0;
  const waiting = new Map<
    number,
    { resolve: (result: unknown) => void; reject: (reason: Error) => void }
  >();
  let gone: Error | undefined;
  // Nobody answers what was asked before, and Node would end without a word.
  socket.onclose = ({ code, reason }) => {
    gone = new Error(`The page of the app is gone: ${code} ${reason}`);
    photographFailure();
    for (const { reject } of waiting.values()) reject(gone);
    waiting.clear();
  };
  socket.onmessage = ({ data }) => {
    const { id, result } = JSON.parse(String(data));
    waiting.get(id)?.resolve(result);
    waiting.delete(id);
  };
  const send = (method: string, params: object) => {
    if (gone) return Promise.reject(gone);
    last += 1;
    const id = last;
    socket.send(JSON.stringify({ id, method, params }));
    return new Promise<unknown>((resolve, reject) =>
      waiting.set(id, { resolve, reject }),
    );
  };
  const read = async <T>(expression: string) => {
    const answer = (await send("Runtime.evaluate", {
      expression,
      returnByValue: true,
    })) as { result: { value: T } };
    return answer.result.value;
  };
  pageText = () => read<string>("document.body.innerText");
  const touch = async (x: number, y: number) => {
    await send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x, y }],
    });
    await send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    await sleep(300);
  };
  const box = (selector: string) =>
    until(`${selector} on the screen`, () =>
      read<{ x: number; y: number; width: number; height: number } | undefined>(
        `document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect().toJSON()`,
      ),
    );
  return {
    count: (selector: string) =>
      read<number>(
        `document.querySelectorAll(${JSON.stringify(selector)}).length`,
      ),
    text: (selector: string) =>
      read<string>(
        `document.querySelector(${JSON.stringify(selector)})?.innerText ?? ""`,
      ),
    press: async (name: string) => {
      const { x, y, width, height } = await box(`button[aria-label="${name}"]`);
      await touch(x + width / 2, y + height / 2);
    },
    play: async (from: string, to: string) => {
      const { x, y, width } = await box("cg-board");
      for (const square of [from, to]) {
        const column = square.charCodeAt(0) - "a".charCodeAt(0);
        const row = 8 - Number(square[1]);
        await touch(
          x + ((column + 0.5) * width) / 8,
          y + ((row + 0.5) * width) / 8,
        );
      }
    },
    close: () => {
      socket.onclose = null;
      socket.close();
    },
  };
}

adb("shell", "cmd", "connectivity", "airplane-mode", "enable");
assert.equal(
  adb("shell", "settings", "get", "global", "airplane_mode_on"),
  "1",
);
adb("install", "-r", apk);

let page = await open();
const engine = 'section[aria-label="Engine analysis"]';
const notation = 'section[aria-label="Notation"]';
await until(
  "a board with 32 pieces",
  async () => (await page.count("cg-board piece")) === 32,
);
photograph("1-start");

await page.play("e2", "e4");
await until("1.e4 in the notation", async () =>
  (await page.text(notation)).includes("e4"),
);
const before = await page.text(notation);
await page.play("e7", "e4");
await sleep(1000);
assert.equal(await page.text(notation), before, "e7-e4 was refused");
console.log("Played e2-e4. Refused e7-e4.");

const depth = async () =>
  Number(/depth (\d+)/.exec(await page.text(engine))?.[1] ?? 0);
await page.press("Start engine");
assert.match(await page.text(engine), /Stockfish 19/);
const first = await until("a depth", depth);
const second = await until("a greater depth", async () => {
  const now = await depth();
  return now > first && now;
});
console.log(`Stockfish 19 went from depth ${first} to depth ${second}.`);
photograph("2-engine");

// There is room for one Stockfish, so its settings must not need a second one.
await page.press("Settings for Stockfish 19");
await until("the settings while the engine runs", async () =>
  /Threads/.test(await page.text("dialog[open]")),
);
photograph("3-settings");
await page.press("Close settings");
await until(
  "the board without the settings over it",
  async () => (await page.count("dialog[open]")) === 0,
);

await page.play("e7", "e5");
await until("1...e5 in the notation", async () =>
  (await page.text(notation)).includes("e5"),
);
await until("a line for White after 1...e5", async () =>
  /^2\. /m.test(
    (await page.text(`${engine} ol`)).replace(/^[+\-#\d.]+\s+(?=\d+\.)/gm, ""),
  ),
);
photograph("4-after-e5");
await page.press("Stop engine");
await until(
  "the button that starts the engine",
  async () => (await page.count('button[aria-label="Start engine"]')) === 1,
);
await page.press("Start engine");
await until("a depth after the second start", depth);
await page.press("Stop engine");
page.close();

adb("shell", "am", "force-stop", app);
page = await open();
await until("the game after a restart", async () =>
  (await page.text(notation)).includes("e5"),
);
assert.equal(await page.count('[role="alert"]'), 0);
photograph("5-restarted");
page.close();
console.log("The game was there after a restart.");
