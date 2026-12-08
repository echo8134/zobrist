import { isDeepStrictEqual } from "node:util";
import { browser, expect } from "@wdio/globals";

type Rectangle = { x: number; y: number; width: number; height: number };
type Tiles = Record<string, Rectangle>;

const entry = (name: string) => browser.$("nav").$(`aria/${name}`);
const title = (name: string) => browser.$("main").$(`button=${name}`);
const menu = () => browser.$('main [role="menu"]');
const status = () => browser.$("main output");
const tile = (name: string) => browser.$(`main section[aria-label="${name}"]`);

async function choose(menuName: string, entryName: string) {
  await title(menuName).click();
  await menu().$(`aria/${entryName}`).click();
  await expect(menu()).not.toExist();
}

// The test code has no types of the window, so the script is a string.
const tiles = (): Promise<Tiles> =>
  browser.execute(`
    return Object.fromEntries(
      [...document.querySelectorAll("main section[aria-label]")].map((tile) => {
        const { x, y, width, height } = tile.getBoundingClientRect();
        return [tile.getAttribute("aria-label"), { x, y, width, height }];
      }),
    );
  `);
/** A tile glides to its place, so the rectangles are right only after the glide. */
async function expectTiles(expected: Tiles) {
  await browser
    .waitUntil(async () => isDeepStrictEqual(await tiles(), expected))
    .catch(() => undefined);
  expect(await tiles()).toEqual(expected);
}

// The tile area of a window of 1280 by 800 pixels starts at 208, 80 and is 1072 by 720 pixels.
const boardAndNotation = {
  Board: { x: 214, y: 86, width: 485, height: 708 },
  Notation: { x: 705, y: 86, width: 569, height: 708 },
};

describe("the page Tiles", () => {
  before(async () => {
    await browser.setWindowSize(1280, 800);
  });

  it("shows the board at the left with 46 percent of the width and the notation at the right", async () => {
    await entry("Tiles").click();

    await expect(status()).toHaveText("Automatic · 2 tiles");
    await expectTiles(boardAndNotation);
    await expect(tile("Board")).toHaveText("Board");
    await expect(tile("Notation")).toHaveText("Notation");
    expect(await browser.$$("main h1").length).toBe(0);
  });

  it("lists board and notation with check marks and the kinds to add in View", async () => {
    await title("View").click();

    expect(
      await menu()
        .$$('[role="menuitem"], [role="menuitemcheckbox"], hr')
        .map(async (each) =>
          (await each.getTagName()) === "hr" ? "---" : each.getText(),
        ),
    ).toEqual([
      "Board",
      "Notation",
      "---",
      "Add engine",
      "Add database",
      "Add endgame tablebase",
    ]);
    for (const name of ["Board", "Notation"]) {
      const checked = menu().$(`aria/${name}`);
      await expect(checked).toHaveAttribute("aria-checked", "true");
      await expect(checked.$("svg")).toBeDisplayed();
    }
  });

  it("puts an engine under the board with 18 percent of the height", async () => {
    await menu().$("aria/Add engine").click();

    await expect(menu()).not.toExist();
    await expectTiles({
      Board: { x: 214, y: 86, width: 485, height: 576 },
      Engine: { x: 214, y: 668, width: 485, height: 126 },
      Notation: boardAndNotation.Notation,
    });
    await expect(status()).toHaveText("Automatic · 3 tiles");
  });

  it("puts one database under the notation and two side by side under it", async () => {
    await choose("View", "Add database");

    await expectTiles({
      Board: { x: 214, y: 86, width: 485, height: 576 },
      Engine: { x: 214, y: 668, width: 485, height: 126 },
      Notation: { x: 705, y: 86, width: 569, height: 386 },
      Database: { x: 705, y: 478, width: 569, height: 316 },
    });

    await choose("View", "Add database");

    await expectTiles({
      Board: { x: 214, y: 86, width: 485, height: 576 },
      Engine: { x: 214, y: 668, width: 485, height: 126 },
      Notation: { x: 705, y: 86, width: 569, height: 351 },
      Database: { x: 705, y: 443, width: 282, height: 351 },
      "Database 2": { x: 993, y: 443, width: 281, height: 351 },
    });
    await expect(status()).toHaveText("Automatic · 5 tiles");
  });
});
