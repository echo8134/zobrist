import { once } from "node:events";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { expect } from "@wdio/globals";
import { accountServer, browserAddress, sessionToken } from "./account-server";
import { playExercise } from "./board";
import { root } from "./collection-games";
import { withDesktopApp } from "./desktop-session";
import { importPgn } from "./file-picker";
import { expectFilePickerReady } from "./library";
import { removeFolder } from "./remove-folder";

const book = `[White "Mate in one"]
[SetUp "1"]
[FEN "6k1/5ppp/8/8/8/8/5PPP/RR4K1 w - - 0 30"]

30. Ra8# *
`;

type Entry = { id: string; body: Record<string, unknown> };

/** The training results of one account, with the calls of issue 850. */
function trainingServer() {
  const account = accountServer(() => origin);
  let origin = "";
  let round = 0;
  let saving = true;
  let updated = false;
  let refused = 0;
  let busy = 0;
  const entries: Entry[] = [];
  const deleteAll = () => {
    round += 1;
    entries.length = 0;
  };
  const server = createServer(async (request, response) => {
    if (await account.handle(request, response)) return;
    const { method, url, headers } = request;
    const answer = (value: unknown) => {
      response.end(JSON.stringify(value));
    };
    const state = () =>
      answer({ training: { saving, bytes: 100 * entries.length } });
    if (
      !account.isOpen() ||
      headers.authorization !== `Bearer ${sessionToken}`
    ) {
      response.writeHead(401).end();
      return;
    }
    if (method !== "GET" && headers.origin !== origin) {
      response.writeHead(403).end();
      return;
    }
    const body = await text(request);
    if (!updated && url?.startsWith("/api/sync")) {
      refused += 1;
      response.writeHead(404).end();
      return;
    }
    if (busy && url === "/api/sync/training") {
      response.writeHead(busy).end();
      return;
    }
    switch (`${method} ${url}`) {
      case "GET /api/me":
        return answer({ id: "workos:alice", collections: [] });
      case "GET /api/sync":
        return state();
      case "PUT /api/sync/training":
        saving = JSON.parse(body).saving;
        return state();
      case "DELETE /api/sync/training":
        deleteAll();
        return answer({ marker: `${round} 0` });
      case "POST /api/sync/training": {
        const news: { marker: string | null; entries: Entry[] } =
          JSON.parse(body);
        const [known, seen] = news.marker?.split(" ").map(Number) ?? [];
        const current = known === round;
        const missing = entries.slice(current ? seen : 0);
        if (current && saving) entries.push(...news.entries);
        return answer({
          saving,
          ...(current ? {} : { restart: news.marker ? "forget" : "merge" }),
          entries: missing,
          marker: `${round} ${entries.length}`,
          more: false,
          refused: [],
        });
      }
      default:
        response.writeHead(404).end();
    }
  });
  return {
    entries,
    account,
    /** As when another computer deletes the results. */
    deleteAll,
    /** How often an earlier server was asked for what it does not know. */
    refused: () => refused,
    /** Answers with this status, or as usual again. */
    beBusy(status: 408 | 429 | 0) {
      busy = status;
    },
    /** Until then the server is one from before the training results. */
    update() {
      updated = true;
    },
    async listen() {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string")
        throw Error("Expected a port");
      origin = `http://127.0.0.1:${address.port}`;
      return String(address.port);
    },
    close: () => server.close(),
  };
}

const main = (app: WebdriverIO.Browser) => app.$("main:not([hidden])");
const account = (app: WebdriverIO.Browser) =>
  app.$('section[aria-labelledby="zobrist-account"]');

describe("training results in the Zobrist account", () => {
  it("shows the results of one computer on the other and deletes them on both", async () => {
    const work = mkdtempSync(join(tmpdir(), "zobrist-training-account-"));
    const source = join(work, "Book.pgn");
    writeFileSync(source, book);
    const pictures = join(root, "target/e2e");
    mkdirSync(pictures, { recursive: true });
    const server = trainingServer();
    const port = await server.listen();
    const on = (
      computer: string,
      visit: (app: WebdriverIO.Browser) => Promise<void>,
    ) => {
      const data = join(work, computer);
      return withDesktopApp(data, visit, {
        ZOBRIST_TEST_ACCOUNT_PORT: port,
        ZOBRIST_TEST_BROWSER_DIR: join(
          data,
          "io.github.echo8134.zobrist.nightly",
        ),
      });
    };
    const signIn = async (app: WebdriverIO.Browser, computer: string) => {
      await app.$("nav").$("aria/User").click();
      const url = await browserAddress(
        app,
        join(work, computer, "io.github.echo8134.zobrist.nightly"),
        () => account(app).$("button=Sign in with Google").click(),
      );
      const params = url.searchParams;
      server.account.expectChallenge(params.get("code_challenge") ?? "");
      await fetch(
        `${params.get("redirect_uri")}?state=${params.get("state")}&code=fixture`,
      );
      await expect(account(app).$('[role="status"]')).toHaveText(
        "Signed in as Alice",
      );
    };
    const importBook = async (app: WebdriverIO.Browser, computer: string) => {
      await app.$("nav").$("aria/Files").click();
      await expectFilePickerReady(app);
      await importPgn(app, source, join(work, computer, "Book.zobrist"));
    };
    const openPuzzles = async (app: WebdriverIO.Browser) => {
      await app.$("nav").$("button=Tactics").click();
      const bar = main(app).$('[role="toolbar"][aria-label="Tactics"]');
      await bar.$("button=Open").click();
      await bar
        .$('[role="menu"][aria-label="Open"]')
        .$('button[aria-label="Book"]')
        .click();
    };
    const solve = async (app: WebdriverIO.Browser) => {
      await playExercise(app, "white", "a1", "a8");
      await expect(verdict(app)).toHaveText(
        "30. Ra8# is right. You solved it.",
      );
    };
    const verdict = (app: WebdriverIO.Browser) =>
      main(app).$('section[aria-label="Puzzle"]').$('[role="status"]');
    const solvedBefore = (app: WebdriverIO.Browser) =>
      main(app).$("p=You solved this one last time.");
    const known = (app: WebdriverIO.Browser) =>
      main(app).$("p*=You know the only puzzle for now.");
    const saving = (app: WebdriverIO.Browser) =>
      account(app).$("label=Save training results in this account");
    const savingSwitch = (app: WebdriverIO.Browser) =>
      account(app).$('input[role="switch"]');
    const remove = (app: WebdriverIO.Browser) =>
      account(app).$("button=Delete…");
    try {
      await on("one", async (app) => {
        // The result is there before the player has an account.
        await importBook(app, "one");
        await openPuzzles(app);
        await solve(app);
        expect(server.entries).toEqual([]);
        await signIn(app, "one");
        await app.waitUntil(() => server.refused() > 1);
        await expect(saving(app)).not.toBeDisplayed();
        await expect(app.$('[role="alert"]')).not.toExist();

        server.update();
        await app.$("nav").$("aria/User").click();
        await app.$("nav").$("button=Tactics").click();
        await app.waitUntil(() => server.entries.length === 1);
        expect(server.entries[0]?.body).toEqual({
          version: 1,
          type: "puzzle",
          position: "6k1/5ppp/8/8/8/8/5PPP/RR4K1 w - -",
          at: expect.any(Number),
          solved: true,
        });
      });
      await on("other", async (app) => {
        await signIn(app, "other");
        await importBook(app, "other");
        await openPuzzles(app);
        await expect(known(app)).toBeDisplayed();

        await app.$("nav").$("aria/User").click();
        await expect(saving(app)).toBeDisplayed();
        await expect(savingSwitch(app)).toBeChecked();
        await expect(remove(app)).toBeDisplayed();
        await app.saveScreenshot(join(pictures, "training-account.png"));
        await saving(app).click();
        await expect(savingSwitch(app)).not.toBeChecked();
        await saving(app).click();
        await expect(savingSwitch(app)).toBeChecked();
        await remove(app).click();
        await account(app).$("button=Delete results").click();
        await expect(remove(app)).not.toBeDisplayed();
        expect(server.entries).toEqual([]);

        await app.$("nav").$("button=Tactics").click();
        await expect(known(app)).not.toBeDisplayed();
      });
      await on("one", async (app) => {
        await openPuzzles(app);
        await expect(
          main(app).$('section[aria-label="Puzzle"]').$("h2"),
        ).toHaveText("White to move");
        expect(server.entries).toEqual([]);

        // What changed while the player was away shows on the way back.
        await solve(app);
        await app.waitUntil(() => server.entries.length === 1);
        await app.$("nav").$("aria/User").click();
        await expect(remove(app)).toBeDisplayed();
        server.deleteAll();
        await app.$("nav").$("button=Tactics").click();
        await expect(verdict(app)).toHaveText("");
        await expect(solvedBefore(app)).not.toBeDisplayed();

        // The app sends a result again by itself when the server was busy.
        server.beBusy(429);
        await solve(app);
        await app.pause(5000);
        expect(server.entries).toEqual([]);
        await expect(app.$('[role="alert"]')).not.toExist();
        server.beBusy(0);
        await app.waitUntil(() => server.entries.length === 1, {
          timeout: 15_000,
        });
        await app.$("nav").$("aria/User").click();
        await remove(app).click();
        await account(app).$("button=Delete results").click();
        await expect(remove(app)).not.toBeDisplayed();
        await app.$("nav").$("button=Tactics").click();
        await expect(verdict(app)).toHaveText("");
        await expect(solvedBefore(app)).not.toBeDisplayed();
      });
    } finally {
      server.close();
      removeFolder(work);
    }
  }).timeout(90_000);
});
