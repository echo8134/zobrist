import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "@wdio/globals";
import { visitPage } from "./desktop-session";
import { importPgn } from "./file-picker";
import { exportOrigin, exportPaths, replyWith } from "./game-export";
import { expectFilePickerReady, expectSelectedCollection } from "./library";
import { inWindow } from "./tiles";

describe("Lichess in a database tile", () => {
  let work: string;
  beforeEach(async () => {
    work = mkdtempSync(join(tmpdir(), "zobrist-examples-"));
    const profile = join(work, "data", "io.github.echo8134.zobrist.nightly");
    mkdirSync(profile, { recursive: true });
    writeFileSync(
      join(profile, "accounts.json"),
      JSON.stringify({
        lichess: {
          id: "rookexample",
          username: "RookExample",
          token: "fixture-only-grant",
        },
      }),
    );
    await replyWith(404);
  });
  afterEach(() => rmSync(work, { recursive: true, force: true }));

  for (const source of ["Masters", "Online"]) {
    it(`opens a game from the ${source} sample at e4 and keeps the original board`, async function () {
      this.timeout(60000);
      const master = source === "Masters";
      await visitPage(
        work,
        "Files",
        async (app) => {
          await app.setWindowSize(1280, 800);
          await app.$("header").$("aria/New board").click();
          await app
            .$('main:not([hidden]) button[aria-label="Database options"]')
            .click();
          await app
            .$('[role="menu"][aria-label="Database options"]')
            .$(`button=Lichess ${source}`)
            .click();
          const pane = app.$(
            `main:not([hidden]) section[aria-label="Lichess ${source}"]`,
          );
          if (master) {
            const label = '[aria-label="Filter Lichess Masters by year"]';
            await pane.$(`button${label}`).click();
            const filters = pane.$(`fieldset${label}`);
            await filters.$('input[name="since"]').setValue("2019");
            await filters.$('input[name="until"]').setValue("2020");
            await filters.$("button=Apply").click();
          } else {
            await pane.$('button[aria-label="Online filters"]').click();
            const filters = pane.$('fieldset[aria-label="Online filters"]');
            await filters.$('button[aria-label="Clear time controls"]').click();
            await expect(filters.$("button=Apply")).toBeDisabled();
            await filters.$("button=Rapid").click();
            await filters
              .$('button[aria-label="Clear average rating"]')
              .click();
            await filters.$("button=2200–2499").click();
            await filters.$("button=Apply").click();
          }
          await pane.$('button[aria-label="Play e4"]').click();
          await pane.$('button[aria-label="Show examples after e5"]').click();
          const table = pane.$('table[aria-label="Lichess sample games"]');
          await expect(table.$$("tbody tr")).toBeElementsArrayOfSize(
            master ? 1 : 2,
          );
          await expect(table).toHaveText(master ? /Spring Open/ : /rapid/);
          expect(
            (await exportPaths()).filter(
              (path) => path.includes("/pgn/") || path.includes("/export/"),
            ),
          ).toEqual([]);
          if (master)
            expect((await exportPaths()).at(-1)).toMatch(
              /\/masters\?.*&since=2019&until=2020$/,
            );
          else
            expect((await exportPaths()).at(-1)).toMatch(
              /speeds=rapid&ratings=2200/,
            );
          const first = table.$('tbody button[aria-label^="Select Ada"]');
          if (master) {
            await first.waitForDisplayed();
            // The embedded driver does not synthesize a native double click.
            const point = await inWindow<string>(
              app,
              `const {x,y,width,height} = document.querySelector(arguments[0]).getBoundingClientRect();
              return [screenX + Math.floor(x + width / 2), screenY + Math.floor(y + height / 2)].join(" ");`,
              'main:not([hidden]) table[aria-label="Lichess sample games"] tbody button[aria-label^="Select Ada"]',
            );
            execFileSync("python3", [
              fileURLToPath(new URL("./native-pointer.py", import.meta.url)),
              ...point.split(" "),
              "2",
            ]);
          } else {
            await first.click();
            await app.keys("ArrowDown");
            await expect(table.$('tr[aria-selected="true"]')).toHaveText(/Eve/);
            await app.keys("Enter");
          }
          await expect(
            app.$$("header [data-board-tab]"),
          ).toBeElementsArrayOfSize(2);
          await expect(
            app.$('header [data-board-tab][aria-selected="true"]'),
          ).toHaveText(master ? "Ada - Ben" : "Eve - Ben");
          await expect(
            app.$('main:not([hidden]) button[aria-current="true"]'),
          ).toHaveText("e4");
          expect((await exportPaths()).at(-1)).toBe(
            master ? "/masters/pgn/Master01" : "/game/export/OnLine02",
          );
          if (!master) {
            await app
              .$('main:not([hidden]) button[aria-label="Previous game"]')
              .click();
            await expect(
              app.$('header [data-board-tab][aria-selected="true"]'),
            ).toHaveText("Ada - Ben");
            await expect(
              app.$('main:not([hidden]) button[aria-current="true"]'),
            ).toHaveText("e4");
            expect((await exportPaths()).at(-1)).toBe("/game/export/OnLine01");
          }
        },
        { ZOBRIST_TEST_EXPORT_PORT: exportOrigin().port },
      );
    });
  }

  it("applies online groups and months together and resets to all games", async function () {
    this.timeout(60000);
    await visitPage(
      work,
      "Files",
      async (app) => {
        await app.setWindowSize(1280, 800);
        await app.$("header").$("aria/New board").click();
        await app
          .$('main:not([hidden]) button[aria-label="Database options"]')
          .click();
        await app
          .$('[role="menu"][aria-label="Database options"]')
          .$("button=Lichess Online")
          .click();
        const pane = app.$(
          'main:not([hidden]) section[aria-label="Lichess Online"]',
        );
        const trigger = pane.$('button[aria-label="Online filters"]');
        const filters = pane.$('fieldset[aria-label="Online filters"]');
        await expect(pane.$('button[aria-label="Play e4"]')).toBeDisplayed();
        await trigger.click();
        await filters.$('button[aria-label="Clear time controls"]').click();
        await filters.$("button=Rapid").click();
        await filters.$("button=Blitz").click();
        await filters.$('button[aria-label="Clear average rating"]').click();
        await filters.$("button=2000–2199").click();
        await filters.$("button=2500+").click();
        await app.execute(
          `const form = arguments[0];
          form.querySelector('input[name="since"]').value = '2020-02';
          form.querySelector('input[name="until"]').value = '2020-05';`,
          await filters.getElement(),
        );
        expect(await exportPaths()).toHaveLength(1);
        await filters.$("button=Apply").click();
        await expect(pane.$('[role="status"]')).toHaveText(
          "No games match this position.",
        );
        const paths = await exportPaths();
        expect(paths).toHaveLength(2);
        expect(paths[1]).toMatch(
          /&since=2020-02&until=2020-05&speeds=blitz%2Crapid&ratings=2000%2C2500$/,
        );
        await pane
          .$('button[aria-label="Compare databases in this tile"]')
          .click();
        await app.keys("Escape");
        const comparison = app.$(
          'main:not([hidden]) section[aria-label="Database comparison"]',
        );
        await expect(comparison.$('th [role="status"]')).toHaveText("No games");
        expect((await exportPaths()).at(-1)).toBe(paths[1]);
        await comparison.$("button=Lichess Online").click();
        await expect(pane.$('[role="status"]')).toHaveText(
          "No games match this position.",
        );
        const returned = await exportPaths();
        expect(returned).toEqual([paths[0], paths[1], paths[1], paths[1]]);
        await trigger.click();
        await expect(filters.$("button=Rapid")).toHaveAttribute(
          "aria-pressed",
          "true",
        );
        await expect(filters.$("button=Bullet")).toHaveAttribute(
          "aria-pressed",
          "false",
        );
        await filters.$("button=Bullet").click();
        await app.keys("Escape");
        await trigger.click();
        await expect(filters.$("button=Bullet")).toHaveAttribute(
          "aria-pressed",
          "false",
        );
        await filters.$("button=Reset").click();
        await expect(pane.$('button[aria-label="Play e4"]')).toBeDisplayed();
        expect(await exportPaths()).toEqual([...returned, paths[0]]);
      },
      { ZOBRIST_TEST_EXPORT_PORT: exportOrigin().port },
    );
  });

  it("compares the position with a local collection only after choosing Lichess", async function () {
    this.timeout(60000);
    await visitPage(
      work,
      "Files",
      async (app) => {
        const browse = join(work, "Browse.zobrist");
        await expectFilePickerReady(app);
        await importPgn(
          app,
          fileURLToPath(
            new URL("../../../cli/tests/fixtures/browse.pgn", import.meta.url),
          ),
          browse,
        );
        await expectSelectedCollection(app, browse);
        await app.$("header").$("aria/New board").click();
        await app.$('main:not([hidden]) button[aria-label="Compare"]').click();
        const pane = app.$('section[aria-label="Database comparison"]');
        await expect(
          pane.$('button[aria-label="Browse, e4, 1 game"]'),
        ).toHaveText("25%");
        expect(await exportPaths()).toEqual([]);
        await pane.$('button[aria-label="Choose comparison sources"]').click();
        await pane
          .$('label[title="Send this position to Lichess"] input')
          .click();
        await app.keys("Escape");
        await expect(
          pane.$('button[aria-label="Lichess Masters, e4, 12 games"]'),
        ).toHaveText("60%");
        const year = '[aria-label="Filter Lichess Masters by year"]';
        await pane.$(`button${year}`).click();
        const filter = pane.$(`fieldset${year}`);
        await filter.$('input[name="since"]').setValue("2020");
        await filter.$("button=Apply").click();
        await expect(pane.$(`button${year}`)).toHaveText("≥ 2020");
        await expect(
          pane.$('button[aria-label="Lichess Masters, e4, 12 games"]'),
        ).toHaveText("60%");
        expect((await exportPaths()).at(-1)).toMatch(/&since=2020$/);
        await expect(
          pane.$('button[aria-label="Filter Browse by year"]'),
        ).toHaveText("All years");
        await expect(
          pane.$('button[aria-label="Browse, e4, 1 game"]'),
        ).toHaveText("25%");
        await pane.$("button=Browse").click();
        await expect(
          app.$('select[aria-label="Reference database"]'),
        ).toHaveValue(browse);
        await expect(
          app.$('main:not([hidden]) button[aria-label="Play e4"]'),
        ).toBeDisplayed();
      },
      { ZOBRIST_TEST_EXPORT_PORT: exportOrigin().port },
    );
  });
});
