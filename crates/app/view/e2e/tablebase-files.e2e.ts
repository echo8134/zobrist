import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "@wdio/globals";
import { chooseBoardTool, showBoardTile } from "./board";
import { visitPage } from "./desktop-session";
import { removeFolder } from "./remove-folder";
import { tile } from "./tiles";

const tables = fileURLToPath(
  new URL("../../tests/fixtures/syzygy", import.meta.url),
);

describe("tablebase files on the computer", () => {
  it("answers from the chosen folder without Lichess until the player forgets it", async () => {
    const work = mkdtempSync(join(tmpdir(), "zobrist-tablebase-"));
    const profile = join(work, "data", "io.github.echo8134.zobrist.nightly");
    const folder = join(work, "syzygy");
    const choice = join(profile, "tablebase-folder.json");
    try {
      mkdirSync(profile, { recursive: true });
      cpSync(tables, folder, { recursive: true });
      writeFileSync(choice, JSON.stringify(folder));
      await visitPage(work, "Settings", async (app) => {
        const page = app.$('main[data-section="Settings"]:not([hidden])');
        await page.$("button=Endgame tablebases").click();
        const settings = app.$('[aria-label="Endgame tablebases"]');
        const summary = settings.$("p=10 files · endgames with up to 3 pieces");
        await expect(summary).toBeDisplayed();
        await expect(settings).toHaveText(expect.stringContaining(folder));

        await app.$("header").$("aria/New board").click();
        await showBoardTile("Endgame tablebase", app);
        const tablebase = tile("Endgame tablebase", app);
        // Without an answer from a file, the tile offers Lichess and names it.
        await expect(tablebase.$("button=Ask Lichess")).toBeDisplayed();
        await chooseBoardTool("Edit", "Set up position…", app);
        const board = app.$("main:not([hidden])");
        await board.$("aria/FEN").setValue("4k3/3Q4/8/8/8/8/8/K7 b - - 17 42");
        await board.$("aria/Use position").click();
        await expect(tablebase.$('[role="status"]')).toHaveText(
          "Black to move: Draw · Your tablebase files",
        );
        await expect(tablebase.$("button=Ask Lichess")).not.toExist();
        await expect(tablebase.$$("tbody tr")).toBeElementsArrayOfSize(2);
        await tablebase.$("aria/Play Kf8").click();
        await expect(tablebase.$('[role="status"]')).toHaveText(
          expect.stringContaining("White to move: Win · DTZ "),
        );

        await app.$("aria/Settings").click();
        await page.$("button=Endgame tablebases").click();
        await settings.$("button=Stop using these files").click();
        await expect(summary).not.toExist();
        expect(readFileSync(choice, "utf8")).toBe("null");
      });
    } finally {
      removeFolder(work);
    }
  });
});
