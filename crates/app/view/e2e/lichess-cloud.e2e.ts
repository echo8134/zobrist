import { once } from "node:events";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { fileURLToPath } from "node:url";
import { expect } from "@wdio/globals";
import { play, showBoardTile } from "./board";
import { visitPage } from "./desktop-session";
import { pick } from "./file-picker";

import { choose, menu, title } from "./tiles";

const opening = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const afterE4 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
const cloud = (app: WebdriverIO.Browser) =>
  app.$('main:not([hidden]) section[aria-label="Lichess Engine"]');
const local = (app: WebdriverIO.Browser) =>
  app.$('main:not([hidden]) section[aria-label="Engine analysis"]');
const toggle = (app: WebdriverIO.Browser) =>
  local(app).$('button[aria-label="Show Lichess line"]');
const extra = (app: WebdriverIO.Browser) =>
  local(app).$('li[aria-label="Lichess line"]');
const toolbar = (app: WebdriverIO.Browser, action: "Start" | "Stop") =>
  app.$(`main:not([hidden]) button[aria-label="${action} engine analysis"]`);

async function onBoard(
  visit: (
    app: WebdriverIO.Browser,
    requests: ServerResponse[],
    program: string,
  ) => Promise<void>,
  withEngine = false,
) {
  const work = mkdtempSync(join(tmpdir(), "zobrist-cloud-"));
  const program = join(work, "local");
  const requests: ServerResponse[] = [];
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (
      request.method !== "GET" ||
      url.pathname !== "/api/cloud-eval" ||
      request.headers.authorization !== undefined ||
      request.headers.cookie !== undefined ||
      (await text(request)) !== "" ||
      url.searchParams.get("multiPv") !== "5" ||
      [...url.searchParams].length !== 2
    ) {
      requests.push(response);
      response.writeHead(400).end();
      return;
    }
    response.setHeader("x-position", url.searchParams.get("fen") ?? "");
    requests.push(response);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    if (!address || typeof address === "string")
      throw Error("Missing test port");
    await visitPage(
      work,
      "Engines",
      async (app) => {
        if (withEngine) {
          copyFileSync(
            new URL("./analysis-engine.sh", import.meta.url),
            program,
          );
          chmodSync(program, 0o700);
          await pick("Engine", program, app);
          await expect(
            app.$("main:not([hidden]) li").$("span=Default"),
          ).toBeDisplayed();
        }
        await app.$("header").$("aria/New board").click();
        await showBoardTile("Engine", app);
        if (withEngine) {
          await expect(local(app).$("li span")).toHaveText("1. e4 e5");
          await expect(toggle(app)).toHaveAttribute("aria-pressed", "false");
          await expect(toggle(app)).toHaveAttribute(
            "title",
            expect.stringContaining(
              "Automatically sends each position (FEN) to Lichess",
            ),
          );
          await expect(toggle(app)).toBeDisplayed();
        } else {
          await expect(local(app).$("aria/Add engine…")).toBeEnabled();
        }
        await expect(cloud(app)).not.toExist();
        await expect(extra(app)).not.toExist();
        expect(requests).toHaveLength(0);
        await visit(app, requests, program);
      },
      { ZOBRIST_TEST_EXPORT_PORT: String(address.port) },
    );
  } finally {
    server.close();
    server.closeAllConnections();
    rmSync(work, { recursive: true, force: true });
  }
}

async function requestFor(
  app: WebdriverIO.Browser,
  requests: ServerResponse[],
  fen: string,
  count = 1,
) {
  await app.waitUntil(() => requests.length === count);
  const response = requests[count - 1];
  if (!response) throw Error("Missing cloud request");
  expect(response.getHeader("x-position")).toBe(fen);
  return response;
}

describe("stored Lichess analysis", () => {
  it("remembers Lichess Engine without a local engine and leaves restored boards idle", async () => {
    await onBoard(async (app, requests) => {
      await title("Engine options", app).click();
      const first = menu(app).$("button");
      await expect(first).toHaveAttribute("aria-label", "Lichess Engine");
      await expect(first.$("svg.lucide-cloud")).toExist();
      await first.click();
      await expect(toolbar(app, "Start").$("svg.lucide-cpu")).toExist();
      await expect(cloud(app).$("aria/Start engine")).toBeEnabled();
      await expect(cloud(app)).toHaveText(
        expect.stringContaining("Automatically sends each position (FEN)"),
      );
      await expect(cloud(app).$("button=Allow auto updates")).not.toExist();
      await expect(cloud(app).$("button=Manual only")).not.toExist();
      await expect(local(app)).not.toExist();
      await choose("Layout", "Save as default layout", app);
      await play(app, "e2", "e4", "e4");
      await app.pause(550);
      expect(requests).toHaveLength(0);
      await toolbar(app, "Start").click();
      await expect(toolbar(app, "Stop").$("svg.lucide-cpu")).toExist();
      await expect(cloud(app).$("aria/Stop engine")).toBeEnabled();
      (await requestFor(app, requests, afterE4)).end(
        JSON.stringify({
          fen: afterE4,
          depth: 25,
          knodes: 800,
          pvs: [
            { cp: 12, moves: "e7e5" },
            { cp: 17, moves: "c7c5" },
            { cp: 21, moves: "e7e6" },
            { cp: 28, moves: "c7c6" },
            { cp: 30, moves: "d7d6" },
          ],
        }),
      );
      await expect(cloud(app).$("header small")).toHaveText(
        "Stored · depth 25",
      );
      await expect(cloud(app).$$("li")).toBeElementsArrayOfSize(2);
      await cloud(app).$("aria/Fewer lines").click();
      await expect(cloud(app).$$("li")).toBeElementsArrayOfSize(1);
      await expect(cloud(app).$("aria/Fewer lines")).toBeDisabled();
      for (let lines = 2; lines <= 5; lines++) {
        await cloud(app).$("aria/More lines").click();
        await expect(cloud(app).$$("li")).toBeElementsArrayOfSize(lines);
      }
      await expect(cloud(app).$("aria/More lines")).toBeDisabled();
      await cloud(app).$("li:nth-child(2) button").click();
      await expect(
        app.$('section[aria-label="Notation"]').$("button=c5"),
      ).toBeDisplayed();
      await app.$("main:not([hidden])").$("aria/Undo").click();
      await expect(
        app.$('section[aria-label="Notation"]').$("button=c5"),
      ).not.toExist();
      expect(requests).toHaveLength(1);
      await app.keys("ArrowLeft");
      (await requestFor(app, requests, opening, 2)).writeHead(404).end();
      await expect(cloud(app)).toHaveText(
        expect.stringContaining("No stored evaluation for this position."),
      );
      await app.refresh();
      await app.$("header").$("aria/New board").click();
      await expect(cloud(app).$("aria/Start engine")).toBeEnabled();
      await play(app, "d2", "d4", "d4");
      await expect(cloud(app).$("aria/Start engine")).toBeEnabled();
      await app.pause(550);
      expect(requests).toHaveLength(2);
    });
  });

  it("keeps menu labels aligned and each toolbar run bound to its starting engine", async () => {
    await onBoard(async (app, requests, program) => {
      const commands = () => readFileSync(`${program}.commands`, "utf8");
      for (const checked of [false, true]) {
        await title("Engine options", app).click();
        const first = menu(app).$("button");
        await expect(first).toHaveAttribute("aria-checked", String(checked));
        expect(
          await app.execute(`
          const [cloud, local] = document.querySelectorAll('[role="menu"][aria-label="Engine options"] button');
          function label(button) {
            const range = document.createRange();
            range.selectNodeContents([...button.childNodes].find(node => node.nodeType === Node.TEXT_NODE));
            return range.getBoundingClientRect();
          }
          return label(cloud).x === label(local).x &&
            label(cloud).right < cloud.querySelector(".lucide-cloud").getBoundingClientRect().left;
        `),
        ).toBe(true);
        await first.click();
      }
      await expect(toolbar(app, "Start")).toHaveAttribute(
        "aria-pressed",
        "false",
      );
      await expect(local(app).$("aria/Stop engine")).toBeEnabled();
      expect(requests).toHaveLength(0);
      await toolbar(app, "Start").click();
      (await requestFor(app, requests, opening)).writeHead(404).end();
      await expect(cloud(app)).toHaveText(
        expect.stringContaining("No stored evaluation"),
      );
      await choose("Engine options", "local", app);
      await expect(cloud(app).$("aria/Stop engine")).toBeEnabled();
      await expect(toolbar(app, "Stop")).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await toolbar(app, "Stop").click();
      await app.waitUntil(() => commands().endsWith("quit\n"));
      await expect(local(app)).not.toExist();
      await expect(cloud(app).$("aria/Stop engine")).toBeEnabled();
      await choose("Engine options", "Lichess Engine", app);
      await toolbar(app, "Stop").click();
      await expect(cloud(app)).not.toExist();
      await expect(toolbar(app, "Start")).toHaveAttribute(
        "aria-pressed",
        "false",
      );
      expect(requests).toHaveLength(1);
    }, true);
  });

  it("adds one marked line to one or two local lines and follows moves without restarting UCI", async () => {
    await onBoard(async (app, requests, program) => {
      const pid = readFileSync(`${program}.pid`, "utf8");
      const lines = () => local(app).$$("ol li");
      await expect(lines()).toBeElementsArrayOfSize(2);
      await toggle(app).click();
      (await requestFor(app, requests, opening)).end(
        JSON.stringify({
          fen: opening,
          depth: 48,
          knodes: 2500,
          pvs: [
            { cp: 18, moves: "g1f3 d7d5" },
            { cp: 23, moves: "c2c4" },
          ],
        }),
      );
      await expect(lines()).toBeElementsArrayOfSize(3);
      expect(
        await app.execute(`
        const list = document.querySelector('main:not([hidden]) section[aria-label="Engine analysis"] ol');
        const box = list.getBoundingClientRect();
        return [...list.children].every(row => {
          const { top, bottom } = row.getBoundingClientRect();
          return top >= box.top && bottom <= box.bottom;
        });
      `),
      ).toBe(true);
      await expect(local(app).$("output")).toHaveText("2");
      await expect(toggle(app)).toHaveAttribute("aria-pressed", "true");
      await expect(extra(app).$("svg.lucide-cloud")).toBeDisplayed();
      await expect(extra(app).$("small")).toHaveText(
        expect.stringContaining("Lichess · depth 48"),
      );
      await expect(extra(app).$("strong")).toHaveText("+0.18");
      await expect(extra(app)).toHaveText(expect.stringContaining("1. Nf3 d5"));
      expect(await extra(app).$("span").getProperty("textContent")).toContain(
        "depth 48 1. Nf3 d5",
      );
      await expect(local(app).$("li strong")).toHaveText("+0.34");
      await expect(local(app).$("li:nth-child(2) strong")).toHaveText("+0.12");
      await local(app).$("aria/Fewer lines").click();
      await expect(local(app).$("output")).toHaveText("1");
      await expect(lines()).toBeElementsArrayOfSize(2);
      await expect(extra(app).$("svg.lucide-cloud")).toBeDisplayed();
      await expect(local(app).$("li strong")).toHaveText("+0.34");
      expect(await local(app).$("ol").getSize("height")).toBeGreaterThanOrEqual(
        24,
      );
      const screenshots = fileURLToPath(
        new URL("../../../../target/e2e", import.meta.url),
      );
      mkdirSync(screenshots, { recursive: true });
      await app.saveScreenshot(join(screenshots, "lichess-cloud.png"));
      await extra(app).$("button").click();
      await expect(
        app.$('section[aria-label="Notation"]').$("button=Nf3"),
      ).toBeDisplayed();
      await app.$("main:not([hidden])").$("aria/Undo").click();
      await expect(
        app.$('section[aria-label="Notation"]').$("button=Nf3"),
      ).not.toExist();
      await toggle(app).click();
      await expect(lines()).toBeElementsArrayOfSize(1);
      await expect(local(app).$("output")).toHaveText("1");
      await expect(extra(app)).not.toExist();
      await toggle(app).click();
      await expect(lines()).toBeElementsArrayOfSize(2);
      expect(requests).toHaveLength(1);
      await play(app, "e2", "e4", "e4");
      await expect(extra(app)).not.toExist();
      (await requestFor(app, requests, afterE4, 2)).writeHead(404).end();
      await expect(local(app).$("li strong")).toHaveText("−0.27");
      await expect(lines()).toBeElementsArrayOfSize(1);
      await expect(local(app).$("output")).toHaveText("1");
      await expect(local(app)).not.toHaveText(
        expect.stringContaining("No stored evaluation"),
      );
      await expect(extra(app)).not.toExist();
      expect(readFileSync(`${program}.pid`, "utf8")).toBe(pid);
    }, true);
  });

  it("lets a stopped local engine change the Lichess choice without sending a position", async () => {
    await onBoard(async (app, requests) => {
      await toggle(app).click();
      (await requestFor(app, requests, opening)).writeHead(404).end();
      await local(app).$("aria/Stop engine").click();
      await expect(toggle(app)).toHaveAttribute("aria-pressed", "true");
      await toggle(app).click();
      await expect(toggle(app)).toHaveAttribute("aria-pressed", "false");
      await play(app, "e2", "e4", "e4");
      await toggle(app).click();
      await expect(toggle(app)).toHaveAttribute("aria-pressed", "true");
      await app.pause(2300);
      expect(requests).toHaveLength(1);
      await local(app).$("aria/Start engine").click();
      await expect(toggle(app)).toHaveAttribute("aria-pressed", "true");
      (await requestFor(app, requests, afterE4, 2)).writeHead(404).end();
    }, true);
  });

  it("remembers the extra line when reopening the same tile and sends nothing while closed", async () => {
    await onBoard(async (app, requests) => {
      await play(app, "e2", "e4", "e4");
      await toggle(app).click();
      (await requestFor(app, requests, afterE4)).writeHead(404).end();
      await toolbar(app, "Stop").click();
      await expect(local(app)).not.toExist();
      // Stopping the tile moves the board underneath coordinate-based clicks.
      await app.waitUntil(() =>
        app.execute<boolean, []>(
          'return !document.getAnimations().some(a => ["left", "top", "width", "height"].includes(a.transitionProperty));',
        ),
      );
      await play(app, "e7", "e5", "e5");
      await app.pause(2300);
      expect(requests).toHaveLength(1);
      await toolbar(app, "Start").click();
      await expect(toggle(app)).toHaveAttribute("aria-pressed", "true");
      const afterE5 =
        "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2";
      (await requestFor(app, requests, afterE5, 2)).writeHead(404).end();
    }, true);
  });

  it("does not copy automatic Lichess lookups to another board", async () => {
    await onBoard(async (app, requests) => {
      await toggle(app).click();
      (await requestFor(app, requests, opening)).writeHead(404).end();
      await app.$("header").$("aria/New board").click();
      await local(app).$("aria/Start engine").click();
      await expect(toggle(app)).toHaveAttribute("aria-pressed", "false");
      await play(app, "e2", "e4", "e4");
      await expect(local(app).$("li strong")).toHaveText("−0.27");
      await play(app, "c7", "c5", "c5");
      await app.pause(2300);
      expect(requests).toHaveLength(1);
    }, true);
  });

  it("ignores a delayed result after leaving and returning to the same position", async () => {
    await onBoard(async (app, requests) => {
      async function callbacks(): Promise<number[]> {
        const ids: unknown = await app.execute(
          "return [...window.__TAURI_INTERNALS__.callbacks.keys()]",
        );
        if (!Array.isArray(ids)) throw Error("Missing desktop callbacks");
        return ids;
      }
      await choose("Engine options", "Lichess Engine", app);
      const before = await callbacks();
      await cloud(app).$("aria/Start engine").click();
      const response = await requestFor(app, requests, opening);
      const pending = (await callbacks()).filter((id) => !before.includes(id));
      expect(pending.length).toBeGreaterThan(0);
      await play(app, "e2", "e4", "e4");
      await app.keys("ArrowLeft");
      await expect(
        app.$('section[aria-label="Notation"] [aria-current]'),
      ).not.toExist();
      response.end(
        JSON.stringify({
          fen: opening,
          depth: 30,
          knodes: 500,
          pvs: [{ moves: "e2e4", cp: 33 }],
        }),
      );
      await app.waitUntil(async () =>
        (await callbacks()).every((id) => !pending.includes(id)),
      );
      await expect(cloud(app).$("aria/Stop engine")).toBeEnabled();
      await expect(cloud(app).$("li")).not.toExist();
      await expect(cloud(app).$('[role="status"]')).toHaveText(
        "Looking up saved analysis…",
      );
      await cloud(app).$("aria/Stop engine").click();
      await expect(cloud(app).$('[role="status"]')).not.toExist();
      expect(requests).toHaveLength(1);
    });
  });

  it("keeps a miss cached and starts local analysis only on demand", async () => {
    await onBoard(async (app, requests) => {
      await local(app).$("aria/Stop engine").click();
      await choose("Engine options", "Lichess Engine", app);
      await cloud(app).$("aria/Start engine").click();
      (await requestFor(app, requests, opening)).writeHead(404).end();
      const miss = expect.stringContaining(
        "No stored evaluation for this position.",
      );
      await expect(cloud(app)).toHaveText(miss);
      await cloud(app).$("aria/Stop engine").click();
      await expect(cloud(app)).not.toHaveText(miss);
      await cloud(app).$("aria/Start engine").click();
      await expect(cloud(app)).toHaveText(miss);
      await cloud(app).$("aria/Stop engine").click();
      await choose("Engine options", "local", app);
      await expect(local(app).$("aria/Start engine")).toBeEnabled();
      await local(app).$("aria/Start engine").click();
      await expect(local(app).$("li strong")).toHaveText("+0.34");
      expect(requests).toHaveLength(1);
    }, true);
  });

  it("reports a lost connection without retrying", async () => {
    await onBoard(async (app, requests) => {
      await choose("Engine options", "Lichess Engine", app);
      await cloud(app).$("aria/Start engine").click();
      (await requestFor(app, requests, opening)).destroy();
      await expect(cloud(app).$('[role="alert"]')).toHaveText(
        expect.stringContaining("Lichess Cloud is unavailable."),
      );
      await title("Engine options", app).click();
      await expect(menu(app).$("aria/Add engine…")).toBeEnabled();
      expect(requests).toHaveLength(1);
    });
  });

  it("observes the Lichess cooldown even after changing boards", async () => {
    await onBoard(async (app, requests) => {
      await choose("Engine options", "Lichess Engine", app);
      await cloud(app).$("aria/Start engine").click();
      (await requestFor(app, requests, opening)).writeHead(429).end();
      const paused = expect.stringContaining("Wait at least a minute.");
      await expect(cloud(app)).toHaveText(paused);
      await app.$("header").$("aria/New board").click();
      await expect(cloud(app).$("aria/Start engine")).toBeEnabled();
      await cloud(app).$("aria/Start engine").click();
      await expect(cloud(app)).toHaveText(paused);
      expect(requests).toHaveLength(1);
    });
  });
});
