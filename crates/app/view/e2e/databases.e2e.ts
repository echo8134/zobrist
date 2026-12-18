import { execFileSync } from "node:child_process";
import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { browser, expect } from "@wdio/globals";
import { openFile } from "./file-picker";
import {
  allCollections,
  documentTab,
  expectSelectedCollection,
  showFiles,
} from "./library";
import { nativeClick } from "./native-pointer";

const root = fileURLToPath(new URL("../../../../", import.meta.url));
const main = () => browser.$("main:not([hidden])");
const entry = () =>
  main().$(
    'section[aria-label="Collections"] button[aria-label="Masters.zobrist"]',
  );
const refresh = () =>
  main().$('section[aria-label="Selected collection"] h2 button');
const count = () => main().$("span=2 games");

function databaseCommand(...args: string[]) {
  return execFileSync(
    join(root, "target/debug/zobrist"),
    ["database", ...args],
    { cwd: root, encoding: "utf8" },
  );
}

async function choose(path: string | null) {
  await openFile(browser, path ? { path, kind: "Zobrist" } : null);
}

describe("local databases", () => {
  it("remembers verified collections and removes only the reference", async () => {
    const directory = mkdtempSync(join(tmpdir(), "zobrist-databases-"));
    const database = join(directory, "Masters.zobrist");
    const invalid = join(directory, "Invalid.zobrist");
    try {
      databaseCommand(
        "create",
        "crates/cli/tests/fixtures/clean.pgn",
        database,
      );
      writeFileSync(invalid, "invalid");
      await showFiles(browser);
      await choose(database);
      await expectSelectedCollection(browser, database);
      await expect(refresh()).toBeDisplayed();
      await expect(count()).toBeDisplayed();
      const picture = await browser.saveScreenshot(
        join(root, "target/e2e/databases-local.png"),
      );
      expect([picture.readUInt32BE(16), picture.readUInt32BE(20)]).toEqual([
        1280, 800,
      ]);

      await choose(database);
      await expectSelectedCollection(browser, database);
      await choose(null);
      await expect(main().$("h1")).toHaveText("Files");
      await expect(documentTab(browser, database)).toHaveAttribute(
        "aria-selected",
        "false",
      );
      await browser.refresh();
      await showFiles(browser);
      const overview = main().$('section[aria-label="Collections"]');
      await expect(overview.$("h2")).toHaveText(/^General\s*1$/);
      await expect(overview.$("h2 span")).toHaveText("1");
      await expect(
        overview.$$('button[aria-label="Masters.zobrist"]'),
      ).toBeElementsArrayOfSize(1);
      await expect(entry()).toBeEnabled();
      await nativeClick(browser, entry(), "middle");
      await expect(documentTab(browser, database)).toHaveAttribute(
        "aria-selected",
        "false",
      );
      await expect(entry()).toBeDisplayed();
      await documentTab(browser, database).click();
      await expectSelectedCollection(browser, database);
      await expect(count()).toBeDisplayed();

      await choose(invalid);
      await expect(main().$("div > p[role=status]")).toHaveText(
        "Not a zobrist database",
      );
      await expect(
        main().$('button[aria-label="Invalid.zobrist"]'),
      ).not.toExist();
      await documentTab(browser, database).click();
      const moved = join(directory, "Moved.zobrist");
      renameSync(database, moved);
      await refresh().click();
      await expect(
        main().$('section[aria-label="Selected collection"] p[role="status"]'),
      ).toHaveText("File unavailable");
      await expect(count()).not.toExist();
      renameSync(moved, database);
      await refresh().click();
      await expect(count()).toBeDisplayed();

      await allCollections(browser);
      await expect(
        main().$('button[aria-label="Invalid.zobrist"]'),
      ).not.toExist();
      await main().$("aria/Manage Masters.zobrist").click();
      await browser
        .$('[role="menu"][aria-label="Manage collection"]')
        .$("button=Remove from Files")
        .click();
      await expect(entry()).not.toExist();
      await expect(documentTab(browser, database)).not.toExist();
      await browser.refresh();
      await showFiles(browser);
      await expect(main().$("h2=Open a file to get started")).toBeDisplayed();
      await expect(entry()).not.toExist();
      expect(databaseCommand("info", database)).toBe("games: 2\n");
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
