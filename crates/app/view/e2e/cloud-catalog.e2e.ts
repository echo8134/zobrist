import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "@wdio/globals";
import { cleanupWdioSession, startWdioSession } from "@wdio/tauri-service";
import { expectMove, play, showBoardTile } from "./board";
import { freePort, withDesktopApp } from "./desktop-session";
import { nativeKey } from "./native-key";
import { nativeClick } from "./native-pointer";
import { tile } from "./tiles";

const code = "synthetic-preview-code-0123456789abcdef";
const afterE5 = "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq e6 0 2";
const afterNf3 =
  "rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2";
const panelSelector =
  'main[data-game]:not([hidden]) section[aria-label="Zobrist Cloud database"]';

const panel = (app: WebdriverIO.Browser) => app.$(panelSelector);
const named = (name: string) =>
  `.//button[contains(@aria-label, "${name}") or contains(., "${name}")]`;
/** The Cloud button stands directly after the split button of the databases. */
const cloudButton = (app: WebdriverIO.Browser) =>
  app
    .$("main[data-game]:not([hidden])")
    .$('.//button[@aria-label="Database options"]/following::button[1]');

/** The app takes the code from its standard input, which the driver leaves empty. */
async function withCloudApp(
  work: string,
  origin: string,
  visit: (app: WebdriverIO.Browser) => Promise<void>,
) {
  const codeFile = join(work, "code");
  writeFileSync(codeFile, `${code}\n`);
  const launcher = join(work, "launch");
  writeFileSync(
    launcher,
    '#!/bin/sh\nexec "$ZOBRIST_TEST_APP" "$@" <"$ZOBRIST_TEST_CODE_FILE"\n',
    { mode: 0o755 },
  );
  const data = join(work, "data");
  const session = await startWdioSession(
    {
      browserName: "tauri",
      "tauri:options": { application: launcher },
      "wdio:tauriServiceOptions": { appArgs: [] },
    },
    {
      driverProvider: "embedded",
      embeddedPort: await freePort(),
      env: {
        ZOBRIST_TEST_APP: fileURLToPath(
          new URL("../../../../target/debug/zobrist-app", import.meta.url),
        ),
        ZOBRIST_TEST_CODE_FILE: codeFile,
        ZOBRIST_CLOUD_ORIGIN: origin,
        ZOBRIST_TEST_BROWSER_DIR: work,
        ZOBRIST_TEST_PROFILE_ROOT: data,
        XDG_DATA_HOME: data,
        XDG_CACHE_HOME: join(work, "cache"),
      },
    },
  );
  session.options.connectionRetryCount = 0;
  try {
    await session.switchToWindow("main");
    await visit(session);
  } finally {
    await cleanupWdioSession(session);
  }
}

describe("the Cloud panel of a board", () => {
  let work: string;
  beforeEach(() => {
    work = mkdtempSync(join(tmpdir(), "zobrist-cloud-"));
  });
  afterEach(() => rmSync(work, { recursive: true, force: true }));

  it("searches the board position only in a chosen collection and keeps the analysis open", async function () {
    this.timeout(120000);
    const positions: string[] = [];
    const fetched: string[] = [];
    const server = createServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (request.headers.authorization !== `Bearer ${code}`)
        response.writeHead(401).end();
      else if (url.pathname === "/api/me")
        response.end(
          JSON.stringify({
            id: "synthetic-player",
            collections: [
              { id: "alpha", name: "Alpha Games", description: "Synthetic" },
              { id: "beta", name: "Beta Games" },
              { id: "archive", name: "Zobrist Complete" },
              { id: "gamma", name: "Gamma Games (Planned)" },
            ],
          }),
        );
      else if (url.pathname === "/api/collections/alpha/position") {
        const fen = url.searchParams.get("fen") ?? "";
        positions.push(fen);
        const san = fen === afterNf3 ? "Nc6" : "Nf3";
        response.end(
          JSON.stringify({
            fen,
            total: 1,
            moves: [{ san, games: 1, white: 1, draws: 0, black: 0 }],
            games: [
              {
                number: 7,
                white: "Ada",
                black: "Ben",
                result: "1-0",
                event: "Synthetic Open",
                year: 2001,
                ply: 3,
              },
            ],
          }),
        );
      } else if (url.pathname.startsWith("/api/collections/alpha/games/")) {
        fetched.push(url.pathname);
        response.end(
          JSON.stringify({
            pgn: '[White "Ada"]\n[Black "Ben"]\n[Result "1-0"]\n\n1. e4 e5 2. Nf3 Nc6 1-0\n',
          }),
        );
      } else response.writeHead(404).end();
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const address = server.address();
      if (!address || typeof address === "string")
        throw Error("Missing test port");
      await withCloudApp(
        work,
        `http://127.0.0.1:${address.port}`,
        async (app) => {
          await app.setWindowSize(1280, 800);
          await app.$("header").$("aria/New board").click();
          await play(app, "e2", "e4", "e4");
          await play(app, "e7", "e5", "e5");
          await play(app, "g1", "f3", "Nf3");
          await play(app, "b8", "c6", "Nc6");
          await app.keys("ArrowLeft");
          await expectMove(app, "Nf3");
          await showBoardTile("Engine", app);
          const kept = [
            app.$("main[data-game]:not([hidden]) cg-board"),
            tile("Engine", app).$('section[aria-label="Engine analysis"]'),
          ];
          for (const element of kept)
            await app.execute(
              'arguments[0].dataset.kept = "yes"',
              await element.getElement(),
            );
          // A search leaves after 350 ms, so a position sent too early would have arrived by then.
          const expectPositions = async (expected: string[]) => {
            await app.pause(550);
            expect(positions).toEqual(expected);
          };
          const expectFits = async () =>
            expect(
              await app.execute(
                "return arguments[0].scrollWidth <= arguments[0].clientWidth",
                await panel(app).getElement(),
              ),
            ).toBe(true);

          await app
            .$(
              'main[data-game]:not([hidden]) button[aria-label="Database options"]',
            )
            .click();
          const options = app.$('[role="menu"][aria-label="Database options"]');
          await expect(options.$("button=Lichess Masters")).toBeDisplayed();
          await expect(options.$("button=Lichess Online")).toBeDisplayed();
          await expect(options.$("button=Zobrist Cloud")).not.toExist();
          await app.keys("Escape");

          await cloudButton(app).click();
          await expect(panel(app).$(named("Alpha Games"))).toBeEnabled();
          await expect(panel(app).$(named("Beta Games"))).toBeEnabled();
          await expect(
            panel(app).$(named("Gamma Games (Planned)")),
          ).toBeDisabled();
          await panel(app).$("a=Lumbra’s Gigabase").click();
          await panel(app).$("a=CC BY-NC 4.0").click();
          await app.waitUntil(
            () =>
              readFileSync(join(work, "browser-addresses"), "utf8")
                .trim()
                .split("\n").length === 2,
          );
          expect(readFileSync(join(work, "browser-addresses"), "utf8")).toBe(
            "https://lumbrasgigabase.com/\nhttps://creativecommons.org/licenses/by-nc/4.0/\n",
          );
          await expectPositions([]);
          await expectMove(app, "Nf3");
          for (const element of kept)
            await expect(element).toHaveAttribute("data-kept", "yes");

          await panel(app).$(named("Alpha Games")).click();
          await expect(
            panel(app).$('button[aria-label="Play Nc6"]'),
          ).toBeDisplayed();
          const cloudGames = () =>
            panel(app).$('table[aria-label="Zobrist Cloud games"]');
          await expect(cloudGames()).toHaveText(
            /Ada[\s\S]*1-0[\s\S]*2001[\s\S]*Synthetic Open/,
          );
          const about = panel(app).$(
            'button[aria-label="About this collection"]',
          );
          const description = panel(app).$("p[popover]");
          await about.click();
          await expect(description).toBeDisplayed();
          await expect(description).toHaveText("Synthetic");
          await app.keys("Escape");
          await expect(description).not.toBeDisplayed();
          await expect(about).toBeFocused();
          await app
            .$('main:not([hidden]) button[aria-label^="Maximize Database"]')
            .click();
          await about.click();
          await app.keys("Escape");
          await expect(description).not.toBeDisplayed();
          await expect(about).toBeFocused();
          nativeKey("enter");
          await expect(description).toBeDisplayed();
          await app.keys("Escape");
          await expect(description).not.toBeDisplayed();
          await app
            .$('main:not([hidden]) button[aria-label^="Restore Database"]')
            .click();
          await expectMove(app, "Nf3");
          await expectPositions([afterNf3]);
          await panel(app).$('button[aria-label="Games"]').click();
          await expect(
            panel(app).$('button[aria-label="Play Nc6"]'),
          ).not.toExist();
          await expect(cloudGames()).toHaveText(/Ada[\s\S]*Synthetic Open/);
          await panel(app).$('button[aria-label="Moves"]').click();

          await tile("Notation", app).$("ol").$("button=e5").click();
          await expectMove(app, "e5");
          await expect(
            panel(app).$('button[aria-label="Play Nf3"]'),
          ).toBeDisplayed();
          await expectPositions([afterNf3, afterE5]);

          await app.setWindowSize(640, 720);
          await expectFits();
          await expect(cloudGames()).toBeDisplayed();
          await panel(app)
            .$('button[aria-label="Back to collections"]')
            .click();
          await expect(panel(app).$(named("Beta Games"))).toBeEnabled();
          await expectFits();
          await app.setWindowSize(1280, 800);

          await panel(app).$(named("Alpha Games")).click();
          await expect(
            panel(app).$('button[aria-label="Play Nf3"]'),
          ).toBeDisplayed();
          await cloudButton(app).click();
          await expect(panel(app)).not.toExist();
          const sent = [...positions];
          await tile("Notation", app).$("ol").$("button=Nf3").click();
          await expectMove(app, "Nf3");
          await expectPositions(sent);

          await cloudButton(app).click();
          await expect(panel(app).$(named("Alpha Games"))).toBeEnabled();
          await expect(app.$$(panelSelector)).toBeElementsArrayOfSize(1);
          await expectPositions(sent);
          for (const element of kept)
            await expect(element).toHaveAttribute("data-kept", "yes");

          await app
            .$('main[data-game]:not([hidden]) button[aria-label="Compare"]')
            .click();
          const comparison = app.$(
            'main[data-game]:not([hidden]) section[aria-label="Database comparison"]',
          );
          await comparison
            .$('button[aria-label="Choose comparison sources"]')
            .click();
          const source = (name: string) =>
            comparison.$(`.//label[contains(., "${name}")]//input`);
          await expect(source("Gamma Games (Planned)")).toBeDisabled();
          await source("Alpha Games").click();
          await app.keys("Escape");
          await expect(
            comparison.$('button[aria-label="Play Nc6"]'),
          ).toBeDisplayed();
          await expect(app.$$(panelSelector)).toBeElementsArrayOfSize(1);

          await panel(app).$(named("Alpha Games")).click();
          await expect(
            panel(app).$('button[aria-label="Play Nc6"]'),
          ).toBeDisplayed();
          const searched = [...positions];
          expect(fetched).toEqual([]);
          await nativeClick(
            app,
            cloudGames().$('button[aria-label^="Select Ada"]'),
            "double",
          );
          await expect(
            app.$$("header [data-board-tab]"),
          ).toBeElementsArrayOfSize(2);
          await expect(
            app.$('header [data-board-tab][aria-selected="true"]'),
          ).toHaveText("Ada - Ben");
          await expect(
            app.$('main:not([hidden]) ol button[aria-current="true"]'),
          ).toHaveText("Nf3");
          expect(fetched).toEqual(["/api/collections/alpha/games/7"]);
          await expectPositions(searched);

          await app.$("header").$("aria/New board").click();
          await expect(panel(app)).not.toExist();
          await cloudButton(app).click();
          await expect(panel(app).$(named("Alpha Games"))).toBeEnabled();
          await expect(app.$$(panelSelector)).toBeElementsArrayOfSize(1);
        },
      );
    } finally {
      server.close();
      server.closeAllConnections();
    }
  });

  it("explains missing access and leaves the comparison usable", async function () {
    this.timeout(60000);
    await withDesktopApp(join(work, "data"), async (app) => {
      await app.setWindowSize(1280, 800);
      await app.$("header").$("aria/New board").click();
      await expect(
        app.$("main[data-game]:not([hidden]) cg-board"),
      ).toBeDisplayed();
      await cloudButton(app).click();
      await expect(panel(app).$('[role="alert"]')).toHaveText(
        "Zobrist Cloud is not set up on this device.",
      );
      await expect(
        panel(app).$("p*=Start Zobrist with Cloud preview access"),
      ).toBeDisplayed();
      await app
        .$('main[data-game]:not([hidden]) button[aria-label="Compare"]')
        .click();
      await expect(
        app.$(
          'main[data-game]:not([hidden]) section[aria-label="Database comparison"]',
        ),
      ).toBeDisplayed();
      await cloudButton(app).click();
      await expect(panel(app)).not.toExist();
    });
  });
});
