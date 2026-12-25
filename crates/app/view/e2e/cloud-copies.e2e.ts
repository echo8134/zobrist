import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "@wdio/globals";
import { play } from "./board";
import { code, withCloudApp } from "./cloud-app";
import { answerNextPicker } from "./file-picker";
import { documentTab, filesToolbar, showFiles } from "./library";
import { removeFolder } from "./remove-folder";
import { choose, tile } from "./tiles";

const notice =
  "Synthetic Archive by Ada\nhttps://lumbrasgigabase.com/\nLicense: CC BY-NC 4.0, https://creativecommons.org/licenses/by-nc/4.0/";

function database(work: string, count = 400) {
  const source = join(work, "archive.pgn");
  const games = Array.from(
    { length: count },
    (_, index) =>
      `[Event "Synthetic Open ${index}"]\n[White "Player ${index}"]\n[Black "Ben"]\n[Result "1-0"]\n\n1. ${index % 4 ? "e4 e5" : "d4 d5"} {Note ${index} is long enough to fill the file} 1-0\n`,
  );
  writeFileSync(source, games.join("\n"));
  const path = join(work, `server-${count}.zobrist`);
  const { status, stderr } = spawnSync(
    fileURLToPath(new URL("../../../../target/debug/zobrist", import.meta.url)),
    ["database", "create", source, path],
    { encoding: "utf8" },
  );
  if (status !== 0) throw new Error(stderr);
  return readFileSync(path);
}

/** Zobrist Cloud and the host of its files. A download stops at `limit` until it is raised. */
async function offerDownload(first: Buffer, limit: number) {
  let bytes = first;
  let games = 400;
  let date = "2026-12-01";
  const starts: number[] = [];
  const held = new Set<() => void>();
  let allowed = limit;
  const send = (response: ServerResponse, start: number) => {
    let sent = start;
    const more = () => {
      if (sent < allowed) response.write(bytes.subarray(sent, allowed));
      sent = Math.max(sent, allowed);
      if (sent >= bytes.length) response.end();
    };
    held.add(more);
    more();
  };
  const server = createServer(({ url = "", headers }, response) => {
    if (url === "/file") {
      expect(headers.authorization).toBeUndefined();
      const start = Number(/^bytes=(\d+)-$/.exec(headers.range ?? "")?.[1]);
      starts.push(start || 0);
      const length = bytes.length - (start || 0);
      if (start)
        response.writeHead(206, {
          "Content-Length": length,
          "Content-Range": `bytes ${start}-${bytes.length - 1}/${bytes.length}`,
        });
      else response.writeHead(200, { "Content-Length": length });
      send(response, start || 0);
    } else if (headers.authorization !== `Bearer ${code}`)
      response.writeHead(401).end();
    else if (url === "/api/me")
      response.end(
        JSON.stringify({
          id: "synthetic-player",
          collections: [
            { id: "archive", name: "Zobrist Complete" },
            { id: "alpha", name: "Alpha Games" },
          ],
        }),
      );
    else if (url.startsWith("/api/collections/archive/download"))
      response.end(
        JSON.stringify({
          sha256: createHash("sha256").update(bytes).digest("hex"),
          date,
          bytes: bytes.length,
          formatVersion: 3,
          games,
          notice,
          url: `${origin}/file`,
          expiresAt: 0,
        }),
      );
    else response.writeHead(404).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error("Missing test port");
  const origin = `http://127.0.0.1:${address.port}`;
  return {
    origin,
    starts,
    publish(newer: Buffer, count: number, day: string) {
      bytes = newer;
      games = count;
      date = day;
      allowed = newer.length;
    },
    allow(limit: number) {
      allowed = limit;
      for (const more of held) more();
    },
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}

describe("a cloud database on this computer", () => {
  let work: string;
  beforeEach(() => {
    work = mkdtempSync(join(tmpdir(), "zobrist-copies-"));
  });
  afterEach(() => removeFolder(work));

  const place = (app: WebdriverIO.Browser) =>
    app
      .$('main:not([hidden]) ul[aria-label="Import from"]')
      .$('.//button[contains(., "Zobrist databases")]');
  const entry = (app: WebdriverIO.Browser) =>
    app.$('main:not([hidden]) section[aria-label="Zobrist Complete"]');
  const state = (app: WebdriverIO.Browser) => entry(app).$('[role="status"]');
  const showDownloads = async (app: WebdriverIO.Browser) => {
    await showFiles(app);
    await filesToolbar(app).$("button=Import").click();
    await place(app).click();
    await expect(entry(app)).toBeDisplayed();
  };

  it("pauses, survives the end of the app and is searched without a connection", async () => {
    const bytes = database(work);
    const cloud = await offerDownload(bytes, 9000);
    const path = join(work, "Complete.zobrist");
    const megabytes = (count: number) => `${(count / 1e6).toFixed(1)} MB`;
    try {
      await withCloudApp(work, cloud.origin, async (app) => {
        await showDownloads(app);
        await expect(entry(app).$("small")).toHaveText(
          `400 games · ${megabytes(bytes.length)} · 1 December 2026`,
        );
        await expect(app.$('section[aria-label="Alpha Games"]')).not.toExist();
        await answerNextPicker("PickNewDatabasePath", path, app);
        await entry(app).$("button=Choose place…").click();
        const percent = `${Math.floor((9000 / bytes.length) * 100)}%`;
        await expect(state(app)).toHaveText(
          `Downloading ${percent} · 0.0 MB of ${megabytes(bytes.length)}`,
        );
        await expect(place(app)).toHaveText(
          `Zobrist databasesDownloading ${percent}`,
        );

        await entry(app).$("button=Pause").click();
        await expect(state(app)).toHaveText(/^Paused/);
        await entry(app).$("button=Continue").click();
        // The host of the file still holds the first connection until the app gives it up.
        await expect(state(app)).toHaveText(/^Downloading/);
      });
      expect(existsSync(path)).toBe(false);
      // Whole steps of 4096 bytes are certain to be on the disk.
      expect(cloud.starts).toEqual([0, 8192]);

      await withCloudApp(work, cloud.origin, async (app) => {
        await showDownloads(app);
        await expect(state(app)).toHaveText(/^Downloading/);
        cloud.allow(bytes.length);
        await expect(entry(app).$("button=Open database")).toBeDisplayed();
        expect(cloud.starts).toEqual([0, 8192, 8192]);
        expect(readFileSync(path).equals(bytes)).toBe(true);
        expect(
          readFileSync(join(work, "Complete (source and license).txt"), "utf8"),
        ).toBe(notice);
        expect(readdirSync(work)).not.toContain("Complete.zobrist.part");
        await entry(app).$("button=Open database").click();
        await expect(documentTab(app, path)).toHaveAttribute(
          "aria-selected",
          "true",
        );
      });
    } finally {
      cloud.close();
    }

    await withCloudApp(work, cloud.origin, async (app) => {
      await showFiles(app);
      await expect(
        app.$('main:not([hidden]) section[aria-label="Reference"]'),
      ).toBeDisplayed();
      await showDownloads(app);
      await expect(entry(app).$("button=Open database")).toBeDisplayed();
      await expect(
        app.$('main:not([hidden]) section[aria-label="Zobrist databases"]'),
      ).toHaveText(
        /Zobrist Cloud could not be reached. Check your connection and try again./,
      );

      await app.$("header").$("aria/New board").click();
      await choose("View", "Add database", app);
      const found = tile("Database", app);
      await expect(found.$("aria/Games after e4")).toHaveText("300");
      await play(app, "e2", "e4", "e4");
      await expect(found.$("aria/Games after e5")).toHaveText("300");
    });
  }).timeout(120_000);

  it("replaces the copy with a newer version and removes it after a question", async () => {
    const newer = database(work, 440);
    const cloud = await offerDownload(database(work), Number.MAX_SAFE_INTEGER);
    const path = join(work, "Complete.zobrist");
    const lists = (app: WebdriverIO.Browser) =>
      app.$(`main:not([hidden]) section[aria-label="Reference"]`);
    try {
      await withCloudApp(work, cloud.origin, async (app) => {
        await showDownloads(app);
        await answerNextPicker("PickNewDatabasePath", path, app);
        await entry(app).$("button=Choose place…").click();
        await entry(app).$("button=Open database").click();
        await expect(documentTab(app, path)).toBeDisplayed();

        cloud.publish(newer, 440, "2027-01-05");
        await showDownloads(app);
        await entry(app).$("button=Update").click();
        await expect(entry(app).$("small")).toHaveText(
          /^440 games · .* · 5 January 2027$/,
        );
        await expect(entry(app).$("button=Update")).not.toExist();
        expect(readFileSync(path).equals(newer)).toBe(true);
        await entry(app).$("button=Open database").click();
        await expect(
          app.$("main:not([hidden])").$("span*=440 games"),
        ).toBeDisplayed();

        await showDownloads(app);
        await entry(app).$("button=Remove from this computer…").click();
        await entry(app).$("button=Keep").click();
        expect(existsSync(path)).toBe(true);
        await entry(app).$("button=Remove from this computer…").click();
        await entry(app).$("button=Delete copy").click();
        await expect(entry(app).$("button=Download")).toBeEnabled();
        await expect(documentTab(app, path)).not.toExist();
        expect(
          readdirSync(work).filter((name) => /^Complete/.test(name)),
        ).toEqual([]);
        await showFiles(app);
        await expect(lists(app)).not.toExist();
      });
    } finally {
      cloud.close();
    }
  }).timeout(90_000);

  it("deletes the unfinished file only after a question", async () => {
    const bytes = database(work);
    const cloud = await offerDownload(bytes, 9000);
    const path = join(work, "Complete.zobrist");
    try {
      await withCloudApp(work, cloud.origin, async (app) => {
        await showDownloads(app);
        await answerNextPicker("PickNewDatabasePath", path, app);
        await entry(app).$("button=Choose place…").click();
        await expect(state(app)).toHaveText(/^Downloading/);
        await entry(app).$("button=Cancel download…").click();
        await entry(app).$("button=Keep").click();
        expect(existsSync(`${path}.part`)).toBe(true);
        await entry(app).$("button=Cancel download…").click();
        await entry(app).$("button=Delete download").click();
        await expect(entry(app).$("button=Download")).toBeEnabled();
        expect(existsSync(`${path}.part`)).toBe(false);
        expect(existsSync(path)).toBe(false);
      });
    } finally {
      cloud.close();
    }
  }).timeout(60_000);

  it("opens Import again at the chosen place and starts Lichess only without an offer", async () => {
    const cloud = await offerDownload(database(work), 9000);
    try {
      await withCloudApp(work, cloud.origin, async (app) => {
        const lichess = app.$(
          'main:not([hidden]) section[aria-label="My Lichess Studies"]',
        );
        const reopen = async () => {
          const button = filesToolbar(app).$("button=Import");
          await button.click();
          await expect(button).toHaveAttribute("aria-pressed", "false");
          await button.click();
        };
        await showDownloads(app);
        await expect(lichess).toExist();
        await reopen();
        await expect(entry(app)).toBeDisplayed();
        await expect(lichess).not.toExist();

        cloud.close();
        await reopen();
        await expect(lichess).toBeDisplayed();
        await expect(place(app)).not.toExist();
      });
    } finally {
      cloud.close();
    }
  }).timeout(60_000);
});
