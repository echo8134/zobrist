import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { expect } from "@wdio/globals";
import { accountServer, browserAddress, sessionToken } from "./account-server";
import { playExercise } from "./board";
import { withDesktopApp } from "./desktop-session";
import { removeFolder } from "./remove-folder";

const puzzle = (id: string, rating: number) => `[Event "Lichess puzzle"]
[Site "https://lichess.org/training/${id}"]
[Result "*"]
[SetUp "1"]
[FEN "6k1/3r1ppp/8/8/8/8/r4PPP/1R4K1 b - - 0 29"]
[PuzzleRating "${rating}"]
[PuzzleDeviation "76"]

29... Raa7 30. Rb8+ Rd8 31. Rxd8# *

`;
const file = zstdCompressSync(puzzle("p1", 1812) + puzzle("p2", 1866));
const sha256 = createHash("sha256").update(file).digest("hex");
const list = {
  source: "Lichess puzzle database",
  packages: [
    {
      id: "1800-1",
      formatVersion: 1,
      minRating: 1800,
      maxRating: 1999,
      part: 1,
      puzzles: 2,
      bytes: file.length,
      sha256,
    },
  ],
};

/** The calls of the server for ready-made puzzles. */
function packageServer() {
  const account = accountServer(() => origin);
  let origin = "";
  let offers = false;
  let holds = false;
  let asked = 0;
  const held: ServerResponse[] = [];
  const server = createServer(async (request, response) => {
    if (await account.handle(request, response)) return;
    if (
      !account.isOpen() ||
      request.headers.authorization !== `Bearer ${sessionToken}`
    ) {
      response.writeHead(401).end();
      return;
    }
    if (request.url === "/api/puzzles/packages") asked += 1;
    if (offers && request.url === "/api/puzzles/packages")
      response.end(JSON.stringify(list));
    else if (offers && request.url === `/api/puzzles/packages/${sha256}`) {
      response.writeHead(200, { "Content-Length": file.length });
      if (holds) {
        response.write(file.subarray(0, 100));
        held.push(response);
      } else response.end(file);
    } else response.writeHead(404).end();
  });
  return {
    account,
    asked: () => asked,
    /** Until then the server is one without puzzles. */
    offer() {
      offers = true;
    },
    /** Sends only the beginning of a file while this is on. */
    hold(on: boolean) {
      holds = on;
      for (const response of held.splice(0)) response.destroy();
    },
    held: () => held.length,
    async listen() {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string")
        throw Error("Expected a port");
      origin = `http://127.0.0.1:${address.port}`;
      return String(address.port);
    },
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}

const main = (app: WebdriverIO.Browser) => app.$("main:not([hidden])");
const account = (app: WebdriverIO.Browser) =>
  app.$('section[aria-labelledby="zobrist-account"]');
const ready = (app: WebdriverIO.Browser) =>
  main(app).$('section[aria-label="Ready-made puzzles"]');
const solving = (app: WebdriverIO.Browser) =>
  main(app).$('section[aria-label="Puzzle"]');
const verdict = (app: WebdriverIO.Browser) => solving(app).$('[role="status"]');
const visit = (app: WebdriverIO.Browser, page: string) =>
  app.$("nav").$(`aria/${page}`).click();

describe("ready-made puzzles", () => {
  it("downloads a range with an account and solves it without one", async () => {
    const work = mkdtempSync(join(tmpdir(), "zobrist-puzzle-packages-"));
    const profile = join(work, "io.github.echo8134.zobrist.nightly");
    const server = packageServer();
    const environment = {
      ZOBRIST_TEST_ACCOUNT_PORT: await server.listen(),
      ZOBRIST_TEST_BROWSER_DIR: profile,
    };
    try {
      await withDesktopApp(
        work,
        async (app) => {
          await visit(app, "Tactics");
          await ready(app).$("button=Sign in…").click();
          const url = await browserAddress(app, profile, () =>
            account(app).$("button=Sign in with Google").click(),
          );
          const params = url.searchParams;
          server.account.expectChallenge(params.get("code_challenge") ?? "");
          await fetch(
            `${params.get("redirect_uri")}?state=${params.get("state")}&code=fixture`,
          );
          await expect(account(app).$('[role="status"]')).toHaveText(
            "Signed in as Alice",
          );

          await visit(app, "Tactics");
          await app.waitUntil(() => server.asked() > 0);
          await expect(ready(app)).not.toExist();
          await expect(main(app).$('[role="alert"]')).not.toExist();

          server.offer();
          await visit(app, "User");
          await visit(app, "Tactics");
          const download = () =>
            ready(app).$('button[aria-label="Download 1800–1999"]');
          await expect(ready(app).$("li")).toHaveText(
            expect.stringContaining("2 puzzles"),
          );
          server.hold(true);
          await download().click();
          await app.waitUntil(() => server.held() === 1);
          await ready(app).$("aria/Cancel download").click();
          await expect(ready(app).$("span=Cancelling…")).toBeDisplayed();
          // The app has to know of it before the connection ends.
          await app.pause(500);
          server.hold(false);
          await expect(download()).toBeEnabled();
          await expect(main(app).$('[role="alert"]')).not.toExist();

          await download().click();
          await ready(app).$('button[aria-label="Solve 1800–1999"]').click();
          await expect(solving(app).$("h2")).toHaveText("White to move");
          await playExercise(app, "white", "g1", "f1");
          await expect(verdict(app)).toHaveText(
            "30. Kf1 is not in the solution. Try another move.",
          );
          await solving(app).$("aria/Skip to next position").click();
          await playExercise(app, "white", "b1", "b8");
          await expect(verdict(app)).toHaveText(
            "30. Rb8+ is right. Find the next move.",
          );
          // The reply comes after a moment.
          await app.pause(900);
          await playExercise(app, "white", "b8", "d8");
          await expect(verdict(app)).toHaveText(
            "31. Rxd8# is right. You solved it.",
          );
          await visit(app, "User");
          await account(app).$("button=Sign out").click();
          await expect(account(app).$('[role="status"]')).toHaveText(
            "Signed out here. Waiting for WorkOS…",
          );
        },
        environment,
      );
      server.close();
      await withDesktopApp(
        work,
        async (app) => {
          await visit(app, "Tactics");
          await ready(app).$('button[aria-label="Solve 1800–1999"]').click();
          await expect(solving(app)).toHaveText(
            expect.stringContaining("Rating 1812 · Puzzle 1"),
          );
          await expect(solving(app)).toHaveText(
            expect.stringContaining("You missed this one last time."),
          );
          await expect(
            solving(app).$("aria/Skip to next position"),
          ).not.toBeEnabled();
          await solving(app).$("button=Open game").click();
          await expect(app.$('[aria-label="Notation"]')).toHaveText(
            expect.stringContaining("Rxd8#"),
          );
        },
        environment,
      );
    } finally {
      server.close();
      removeFolder(work);
    }
  }).timeout(120_000);
});
