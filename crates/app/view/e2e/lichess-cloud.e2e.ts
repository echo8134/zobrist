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

const opening = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const afterE4 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
const cloud = (app: WebdriverIO.Browser) =>
  app.$('section[aria-label="Lichess Cloud"]');
const lookup = (app: WebdriverIO.Browser) =>
  cloud(app).$("button=Lichess Cloud");
const local = (app: WebdriverIO.Browser) =>
  app.$('section[aria-label="Engine analysis"]');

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
        await expect(cloud(app)).toHaveText(
          expect.stringContaining("Sends this position (FEN) to Lichess."),
        );
        if (withEngine)
          await expect(local(app).$("li span")).toHaveText("1. e4 e5");
        const visible = await app.execute(`
          const cloud = document.querySelector('section[aria-label="Lichess Cloud"]');
          const bottom = cloud.parentElement.getBoundingClientRect().bottom;
          return cloud.querySelector("button").getBoundingClientRect().bottom <= bottom &&
            cloud.querySelector("span").getBoundingClientRect().bottom <= bottom;
        `);
        expect(visible).toBe(true);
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

async function ask(
  app: WebdriverIO.Browser,
  requests: ServerResponse[],
  fen: string,
) {
  const count = requests.length;
  await lookup(app).click();
  await app.waitUntil(() => requests.length === count + 1);
  await expect(lookup(app)).toBeDisabled();
  const response = requests[count];
  if (!response) throw Error("Missing cloud request");
  expect(response.getHeader("x-position")).toBe(fen);
  return response;
}

describe("stored Lichess Cloud analysis", () => {
  it("remembers the cloud choice without a local engine but renews consent after reload", async () => {
    await onBoard(async (app, requests) => {
      await app.$("main:not([hidden])").$("aria/Engine options").click();
      const first = app.$('[role="menu"][aria-label="Engine options"] button');
      await expect(first).toHaveAttribute("aria-label", "Lichess Cloud");
      await expect(first.$("svg")).toExist();
      await first.click();
      const allow = () => cloud(app).$("button=Allow auto updates");
      await expect(allow()).toBeEnabled();
      await expect(cloud(app)).toHaveText(
        expect.stringContaining("each new position (FEN)"),
      );
      await play(app, "e2", "e4", "e4");
      expect(requests).toHaveLength(0);
      await allow().click();
      await app.waitUntil(() => requests.length === 1);
      expect(requests[0]?.getHeader("x-position")).toBe(afterE4);
      requests[0]?.end(
        JSON.stringify({
          fen: afterE4,
          depth: 25,
          knodes: 800,
          pvs: [
            { cp: 12, moves: "e7e5" },
            { cp: 17, moves: "c7c5" },
            { cp: 21, moves: "e7e6" },
          ],
        }),
      );
      await expect(cloud(app).$$("li")).toBeElementsArrayOfSize(2);
      await cloud(app).$("aria/More cloud lines").click();
      await expect(cloud(app).$$("li")).toBeElementsArrayOfSize(3);
      await cloud(app).$("aria/Fewer cloud lines").click();
      await expect(cloud(app).$$("li")).toBeElementsArrayOfSize(2);
      await app.keys("ArrowLeft");
      await app.waitUntil(() => requests.length === 2);
      expect(requests[1]?.getHeader("x-position")).toBe(opening);
      requests[1]?.writeHead(404).end();
      await expect(cloud(app)).toHaveText(
        expect.stringContaining("No stored evaluation for this position."),
      );
      await app.refresh();
      await app.$("header").$("aria/New board").click();
      await showBoardTile("Engine", app);
      await expect(allow()).toBeEnabled();
      await expect(cloud(app).$("button=Stop auto updates")).not.toExist();
      await play(app, "d2", "d4", "d4");
      await expect(allow()).toBeEnabled();
      // A leaked auto-update would send the new position after 400 ms.
      await app.pause(550);
      expect(requests).toHaveLength(2);
    });
  });

  it("stops a local fallback from the toolbar without cancelling approved cloud updates", async () => {
    await onBoard(async (app, requests, program) => {
      const main = app.$("main:not([hidden])");
      const stop = () => main.$("aria/Stop engine analysis");
      const commands = () => readFileSync(`${program}.commands`, "utf8");
      await main.$("aria/Engine options").click();
      await app
        .$('[role="menu"][aria-label="Engine options"]')
        .$("aria/Lichess Cloud")
        .click();
      await expect(stop()).toHaveAttribute("aria-pressed", "true");
      await stop().click();
      await app.waitUntil(() => commands().endsWith("quit\n"));
      await expect(local(app).$("aria/Start engine")).toBeEnabled();
      expect(requests).toHaveLength(0);

      await cloud(app).$("button=Allow auto updates").click();
      await app.waitUntil(() => requests.length === 1);
      requests[0]?.writeHead(404).end();
      await cloud(app).$("button=Start local engine").click();
      await expect(local(app).$("li span")).toHaveText("1. e4 e5");
      await expect(stop()).toHaveAttribute("aria-pressed", "true");
      await stop().click();
      await app.waitUntil(() => commands().match(/^quit$/gm)?.length === 2);
      await expect(cloud(app).$("button=Stop auto updates")).toBeEnabled();
      await stop().click();
      await expect(cloud(app).$("button=Allow auto updates")).toBeEnabled();
      await expect(main.$("aria/Start engine analysis")).toHaveAttribute(
        "aria-pressed",
        "false",
      );
      expect(requests).toHaveLength(1);
    }, true);
  });

  it("adds a stored line without replacing the local search or repeating the request", async () => {
    await onBoard(async (app, requests, program) => {
      await expect(local(app).$("li span")).toHaveText("1. e4 e5");
      const pid = readFileSync(`${program}.pid`, "utf8");
      await play(app, "e2", "e4", "e4");
      await expect(local(app).$("li strong")).toHaveText("−0.27");
      expect(requests).toHaveLength(0);
      const response = await ask(app, requests, afterE4);
      response.end(
        JSON.stringify({
          fen: afterE4,
          depth: 48,
          knodes: 2500,
          pvs: [
            { cp: 18, moves: "e7e5 g1f3" },
            { cp: 23, moves: "c7c5 g1f3" },
            { cp: 25, moves: "e7e6" },
            { cp: 28, moves: "c7c6" },
            { cp: 30, moves: "d7d6" },
          ],
        }),
      );
      await expect(cloud(app).$$("li")).toBeElementsArrayOfSize(5);
      await expect(cloud(app)).toHaveText(
        expect.stringContaining("Stored · depth 48"),
      );
      await expect(cloud(app).$("li strong")).toHaveText("+0.18");
      await expect(cloud(app).$("li span")).toHaveText("1... e5 2. Nf3");
      await expect(local(app).$("li strong")).toHaveText("−0.27");
      expect(await local(app).$("ol").getSize("height")).toBeGreaterThanOrEqual(
        24,
      );
      const screenshots = fileURLToPath(
        new URL("../../../../target/e2e", import.meta.url),
      );
      mkdirSync(screenshots, { recursive: true });
      await app.saveScreenshot(join(screenshots, "lichess-cloud.png"));
      await cloud(app).$("li:nth-child(2) button").click();
      await expect(
        app.$('section[aria-label="Notation"]').$("button=c5"),
      ).toBeDisplayed();
      await app.$("main:not([hidden])").$("aria/Undo").click();
      await expect(
        app.$('section[aria-label="Notation"]').$("button=c5"),
      ).not.toExist();
      await cloud(app).$("button=Hide").click();
      await lookup(app).click();
      await expect(cloud(app).$$("li")).toBeElementsArrayOfSize(5);
      expect(requests).toHaveLength(1);
      expect(readFileSync(`${program}.pid`, "utf8")).toBe(pid);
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
      const before = await callbacks();
      const response = await ask(app, requests, opening);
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
      await expect(lookup(app)).toBeEnabled();
      await expect(cloud(app).$("li")).not.toExist();
      await expect(cloud(app).$('[role="status"]')).not.toExist();
      expect(requests).toHaveLength(1);
    });
  });

  it("keeps a miss cached and starts local analysis only on demand", async () => {
    await onBoard(async (app, requests) => {
      await local(app).$("aria/Stop engine").click();
      (await ask(app, requests, opening)).writeHead(404).end();
      await expect(cloud(app)).toHaveText(
        expect.stringContaining("No stored evaluation for this position."),
      );
      await lookup(app).click();
      await expect(cloud(app).$("button=Start local engine")).toBeEnabled();
      await expect(local(app).$("aria/Start engine")).toBeEnabled();
      await cloud(app).$("button=Start local engine").click();
      await expect(local(app).$("li strong")).toHaveText("+0.34");
      expect(requests).toHaveLength(1);
    }, true);
  });

  it("reports a lost connection without retrying", async () => {
    await onBoard(async (app, requests) => {
      (await ask(app, requests, opening)).destroy();
      await expect(cloud(app)).toHaveText(
        expect.stringContaining("Lichess Cloud is unavailable."),
      );
      await expect(local(app).$("aria/Add engine…")).toBeEnabled();
      expect(requests).toHaveLength(1);
    });
  });

  it("observes the Lichess cooldown even after changing boards", async () => {
    await onBoard(async (app, requests) => {
      (await ask(app, requests, opening)).writeHead(429).end();
      const paused = expect.stringContaining("Wait at least a minute.");
      await expect(cloud(app)).toHaveText(paused);
      await app.$("header").$("aria/New board").click();
      await expect(lookup(app)).toBeEnabled();
      await lookup(app).click();
      await expect(cloud(app)).toHaveText(paused);
      expect(requests).toHaveLength(1);
    });
  });
});
