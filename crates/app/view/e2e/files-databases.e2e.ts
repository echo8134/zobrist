import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "@wdio/globals";
import { root, table } from "./collection-games";
import { visitPage } from "./desktop-session";
import { importPgn } from "./file-picker";
import { allCollections, expectSelectedCollection, showFiles } from "./library";
import { nativeClick } from "./native-pointer";
import { removeFolder } from "./remove-folder";
import { choose } from "./tiles";

const main = (app: WebdriverIO.Browser) => app.$("main:not([hidden])");
const section = (app: WebdriverIO.Browser, name: string) =>
  main(app).$(`section[aria-label="${name}"]`);
const facts = (app: WebdriverIO.Browser, name: string) =>
  main(app).$(`button[aria-label="${name}.zobrist"]`).$("[data-facts]");

describe("the databases in Files", () => {
  let work: string;
  beforeEach(() => {
    work = mkdtempSync(join(tmpdir(), "zobrist-tiles-"));
  });
  afterEach(() => removeFolder(work));

  it("shows each database as a tile with its use and games, or as a list that stays chosen", async () => {
    const games = join(work, "Games.pgn");
    writeFileSync(games, "1. e4 e5 *\n\n1. d4 d5 *\n");
    const club = join(work, "Club.zobrist");
    const lines = join(work, "Lines.zobrist");
    const earlier = join(work, "Earlier.zobrist");
    await visitPage(work, "Files", async (app) => {
      await importPgn(app, games, club);
      await allCollections(app);
      await importPgn(app, games, lines);
      await allCollections(app);
      await expect(facts(app, "Club")).toHaveText("General · 2 games");
      await main(app).$("aria/Manage Lines.zobrist").click();
      await app.$('[role="menu"]').$("aria/Use as").click();
      await app
        .$('[role="menu"][aria-label="Use as"]')
        .$("aria/White repertoire")
        .click();
      await expect(facts(app, "Lines")).toHaveText(
        "White repertoire · 2 games",
      );

      await nativeClick(app, main(app).$("aria/Club.zobrist"), "right");
      await expect(
        app.$('[role="menu"][aria-label="Manage collection"]'),
      ).toBeDisplayed();
      await app.keys("Escape");

      // A game that is added to a database raises its number.
      await main(app).$("aria/Lines.zobrist").click();
      await nativeClick(app, app.$(`${table} tbody td:nth-child(2)`), "double");
      await app.$("main[data-game]:not([hidden])").waitForDisplayed();
      await choose("Game", "Save as new game", app);
      const dialog = main(app).$("dialog[open]");
      await app.execute(
        `arguments[0].value = arguments[1];
        arguments[0].dispatchEvent(new Event("change", { bubbles: true }));`,
        await dialog
          .$('select[aria-label="Destination database"]')
          .getElement(),
        club,
      );
      await dialog.$("button=Add game").click();
      await expect(dialog).not.toExist();
      await allCollections(app);
      await expect(facts(app, "Club")).toHaveText("General · 3 games");

      await main(app).$("aria/List").click();
      await expect(facts(app, "Club")).toHaveText("3 games");
      await expect(section(app, "White repertoire").$("h2 span")).toHaveText(
        "1",
      );
    });

    renameSync(club, join(work, "Away.zobrist"));
    copyFileSync(
      join(root, "crates/store/tests/fixtures/version-1.zobrist"),
      earlier,
    );
    const before = readFileSync(earlier);
    const profile = join(work, "data", "io.github.echo8134.zobrist.nightly");
    writeFileSync(
      join(profile, "databases.json"),
      JSON.stringify([club, earlier, lines]),
    );
    await visitPage(work, "Files", async (app) => {
      await expect(main(app).$("aria/List")).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await main(app).$("aria/Tiles").click();
      await expect(facts(app, "Lines")).toHaveText(
        "White repertoire · 2 games",
      );
      // A file that is away or in an earlier format has no number and stays as it is.
      await expect(facts(app, "Club")).toHaveText("General");
      await expect(facts(app, "Earlier")).toHaveText("General");
      expect(readFileSync(earlier)).toEqual(before);
      // One column leaves the heading and its switch in their place.
      await app.setWindowSize(620, 800);
      const picture = await app.saveScreenshot(
        join(root, "target/e2e/files-databases-narrow.png"),
      );
      expect(picture.readUInt32BE(16)).toBe(620);
      const heading = section(app, "Collections").$("h2=Databases");
      const above = await heading.getLocation("y");
      const tile = await main(app).$("aria/Lines.zobrist").getLocation("y");
      expect(await heading.getSize("height")).toBeGreaterThan(0);
      expect(above).toBeLessThan(tile);
      await main(app).$("aria/Lines.zobrist").click();
      await expectSelectedCollection(app, lines);
    });
  });

  it("brings a removed database back with its use, or says that its file is away", async () => {
    const games = join(work, "Games.pgn");
    writeFileSync(games, "1. e4 e5 *\n");
    const lines = join(work, "Lines.zobrist");
    await visitPage(work, "Files", async (app) => {
      const manage = async (entry: string) => {
        await main(app).$("aria/Manage Lines.zobrist").click();
        await app.$('[role="menu"]').$(`aria/${entry}`).click();
      };
      const undo = () => main(app).$("button=Undo");
      await importPgn(app, games, lines);
      await allCollections(app);
      await manage("Use as");
      await app
        .$('[role="menu"][aria-label="Use as"]')
        .$("aria/White repertoire")
        .click();
      await expect(facts(app, "Lines")).toHaveText("White repertoire · 1 game");

      await manage("Remove from Files");
      await expect(main(app).$("aria/Lines.zobrist")).not.toExist();
      await expect(
        main(app).$("span=Removed Lines from Files. The file stays in place."),
      ).toBeDisplayed();
      await app.$("nav").$("aria/Tactics").click();
      await showFiles(app);
      await undo().click();
      await expect(facts(app, "Lines")).toHaveText("White repertoire · 1 game");
      await expect(undo()).not.toExist();

      await manage("Remove from Files");
      await expect(undo()).toBeDisplayed();
      renameSync(lines, join(work, "Away.zobrist"));
      await undo().click();
      await expect(main(app).$('p[role="status"]')).toHaveText(
        "File unavailable",
      );
      await expect(main(app).$("aria/Lines.zobrist")).not.toExist();
    });
  });
});
