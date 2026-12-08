import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { browser, expect } from "@wdio/globals";

const screenshots = fileURLToPath(
  new URL("../../../../target/e2e", import.meta.url),
);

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

// The test code has no types of the window, so a script is a string and its answer has no type.
async function inWindow<Answer>(script: string, ...values: string[]) {
  const answer: unknown = await browser.execute(script, ...values);
  return answer as Answer;
}

const tiles = () =>
  inWindow<Tiles>(`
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

const rectangleOf = (selector: string) =>
  inWindow<Rectangle>(
    `const { x, y, width, height } = document.querySelector(arguments[0]).getBoundingClientRect();
    return { x, y, width, height };`,
    selector,
  );
/** The part of the page that the tiles stand on. It is larger than its window when the page scrolls. */
const layer = () => rectangleOf("main > div:last-child > div");

const minimums: Record<string, { width: number; height: number }> = {
  Board: { width: 230, height: 270 },
  Notation: { width: 230, height: 170 },
  Engine: { width: 270, height: 96 },
  Database: { width: 270, height: 150 },
  "Endgame tablebase": { width: 210, height: 110 },
};
/**
 * What breaks the layout: a tile under its minimum size, or a tile that is not 6 pixels from
 * its neighbours and from the edge. Tiles that are each grown by half a gap and cover the
 * layer less half a gap at its edge, without an overlap, have exactly one gap between them.
 */
function faults(shown: Tiles, within: Rectangle) {
  const found: string[] = [];
  const grown = Object.entries(shown).map(([name, { x, y, width, height }]) => {
    const least = minimums[name.replace(/ \d+$/, "")];
    if (!least || width < least.width || height < least.height)
      found.push(`${name} is ${width} by ${height}`);
    return {
      name,
      left: x - 3,
      top: y - 3,
      right: x + width + 3,
      bottom: y + height + 3,
    };
  });
  const edge = {
    left: within.x + 3,
    top: within.y + 3,
    right: within.x + within.width - 3,
    bottom: within.y + within.height - 3,
  };
  let covered = 0;
  grown.forEach((one, place) => {
    covered += (one.right - one.left) * (one.bottom - one.top);
    if (
      one.left < edge.left ||
      one.top < edge.top ||
      one.right > edge.right ||
      one.bottom > edge.bottom
    )
      found.push(`${one.name} is less than 6 pixels from the edge`);
    for (const other of grown.slice(place + 1))
      if (
        one.left < other.right &&
        other.left < one.right &&
        one.top < other.bottom &&
        other.top < one.bottom
      )
        found.push(
          `${one.name} and ${other.name} are less than 6 pixels apart`,
        );
  });
  const whole = (edge.right - edge.left) * (edge.bottom - edge.top);
  if (covered !== whole)
    found.push(`the tiles cover ${covered} of ${whole} square pixels`);
  return found;
}
/** Waits for the glide to end, then expects this many tiles that fill the layer without a fault. */
async function expectFilledBy(count: number) {
  const found = async () => {
    const shown = await tiles();
    const names = Object.keys(shown);
    return [
      ...(names.length === count ? [] : [`the page shows ${names.join(", ")}`]),
      ...faults(shown, await layer()),
    ];
  };
  await browser
    .waitUntil(async () => (await found()).length === 0)
    .catch(() => undefined);
  expect(await found()).toEqual([]);
}

const gapBesideBoard = 'main hr[aria-orientation="vertical"]';
async function dragGap(distance: number) {
  const { x, y, width, height } = await rectangleOf(gapBesideBoard);
  const from = { x: Math.round(x + width / 2), y: Math.round(y + height / 2) };
  await browser
    .action("pointer")
    .move(from)
    .down()
    .move({ x: from.x + distance, y: from.y, duration: 100 })
    .up()
    .perform();
}
/** Puts the real pointer on the middle of an element and clicks there this many times. */
async function point(selector: string, clicks: number) {
  const place = await inWindow<string>(
    `const { x, y, width, height } = document.querySelector(arguments[0]).getBoundingClientRect();
    return [screenX + Math.floor(x + width / 2), screenY + Math.floor(y + height / 2)].join(" ");`,
    selector,
  );
  execFileSync("python3", [
    fileURLToPath(new URL("./native-pointer.py", import.meta.url)),
    ...place.split(" "),
    String(clicks),
  ]);
}
const hover = (name: string) => point(`main section[aria-label="${name}"]`, 0);
const square = () => rectangleOf('main section[aria-label="Board"] div div');
const closeControl = (name: string) => tile(name).$(`aria/Close ${name}`);
const opacity = async (name: string) =>
  Number((await closeControl(name).getCSSProperty("opacity")).value);

// The tile area of a window of 1280 by 800 pixels starts at 208, 80 and is 1072 by 720 pixels.
const wholeArea = { x: 208, y: 80, width: 1072, height: 720 };
const boardAndNotation = {
  Board: { x: 214, y: 86, width: 485, height: 708 },
  Notation: { x: 705, y: 86, width: 569, height: 708 },
};

async function startAgain() {
  await browser.refresh();
  await entry("Tiles").click();
  await expect(status()).toHaveText("Automatic · 2 tiles");
  await expectTiles(boardAndNotation);
}

describe("the page Tiles", () => {
  before(async () => {
    await browser.setWindowSize(1280, 800);
    mkdirSync(screenshots, { recursive: true });
  });

  it("shows the board at the left with 46 percent of the width and the notation at the right", async () => {
    await entry("Tiles").click();

    await expect(status()).toHaveText("Automatic · 2 tiles");
    await expectTiles(boardAndNotation);
    await expect(tile("Board")).toHaveText("Board");
    await expect(tile("Notation")).toHaveText("Notation");
    expect(await square()).toEqual({
      x: 244.5,
      y: 228,
      width: 424,
      height: 424,
    });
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

  it("lays out ten tiles without an overlap, with gaps of 6 pixels and no tile under its minimum size", async () => {
    for (const kind of [
      "engine",
      "endgame tablebase",
      "database",
      "engine",
      "endgame tablebase",
    ])
      await choose("View", `Add ${kind}`);

    await expect(status()).toHaveText("Automatic · 10 tiles");
    await expectFilledBy(10);
    expect(Object.keys(await tiles()).sort()).toEqual([
      "Board",
      "Database",
      "Database 2",
      "Database 3",
      "Endgame tablebase",
      "Endgame tablebase 2",
      "Engine",
      "Engine 2",
      "Engine 3",
      "Notation",
    ]);
    expect(await layer()).toEqual(wholeArea);
    await browser.saveScreenshot(`${screenshots}/tiles-ten.png`);

    await title("View").click();
    for (const name of ["Add engine", "Add database", "Add endgame tablebase"])
      await expect(menu().$(`aria/${name}`)).toBeDisabled();
    for (const name of ["Board", "Notation"])
      await expect(menu().$(`aria/${name}`)).toBeEnabled();
    await title("View").click();
    await expect(menu()).not.toExist();
  });

  it("shows the close control of the tile under the pointer and closes that tile", async () => {
    await hover("Board");
    await browser.waitUntil(async () => (await opacity("Board")) === 1, {
      timeoutMsg: "The close control of the board does not show",
    });
    expect(await opacity("Engine 2")).toBe(0);

    await hover("Engine 2");
    await browser.waitUntil(async () => (await opacity("Engine 2")) === 1, {
      timeoutMsg: "The close control of Engine 2 does not show",
    });
    await closeControl("Engine 2").click();

    await expect(status()).toHaveText("Automatic · 9 tiles");
    await expect(tile("Engine 2")).not.toExist();
    await expectFilledBy(9);
    expect(await layer()).toEqual(wholeArea);
  });

  it("keeps every tile at its minimum size in a small window and scrolls", async () => {
    await choose("View", "Add engine");
    await expectFilledBy(10);

    await browser.setWindowSize(900, 600);

    await browser.waitUntil(async () => (await layer()).width === 1070, {
      timeoutMsg: "The tiles do not take the width that they need",
    });
    await expectFilledBy(10);
    expect(await layer()).toEqual({ x: 208, y: 80, width: 1070, height: 602 });
    expect(
      await browser.execute(`
        const { clientWidth, clientHeight, scrollWidth, scrollHeight } =
          document.querySelector("main > div:last-child");
        return { clientWidth, clientHeight, scrollWidth, scrollHeight };
      `),
    ).toEqual({
      clientWidth: 692,
      clientHeight: 520,
      scrollWidth: 1070,
      scrollHeight: 602,
    });
    await expect(status()).toHaveText("Automatic · 10 tiles");

    await browser.setWindowSize(1280, 800);
    await browser.waitUntil(async () => (await layer()).width === 1072, {
      timeoutMsg: "The tiles do not fill the larger window",
    });
    await expectFilledBy(10);
  });

  it("closes the board from View, so the notation fills the page, and opens it at the left again", async () => {
    await startAgain();

    await choose("View", "Board");

    await expectTiles({
      Notation: { x: 214, y: 86, width: 1060, height: 708 },
    });
    await expect(status()).toHaveText("Automatic · 1 tile");
    await title("View").click();
    await expect(menu().$("aria/Board")).toHaveAttribute(
      "aria-checked",
      "false",
    );

    await menu().$("aria/Board").click();

    await expectTiles(boardAndNotation);
    await expect(status()).toHaveText("Automatic · 2 tiles");
  });

  it("resizes at the gap, which makes the layout custom, and evens out on a double click", async () => {
    await dragGap(100);

    await expectTiles({
      Board: { x: 214, y: 86, width: 585, height: 708 },
      Notation: { x: 805, y: 86, width: 469, height: 708 },
    });
    await expect(status()).toHaveText("Custom · 2 tiles");
    expect(await square()).toEqual({
      x: 242.5,
      y: 176,
      width: 528,
      height: 528,
    });

    await point(gapBesideBoard, 2);

    await expectTiles({
      Board: { x: 214, y: 86, width: 527, height: 708 },
      Notation: { x: 747, y: 86, width: 527, height: 708 },
    });
    await expect(status()).toHaveText("Custom · 2 tiles");
  });

  it("splits a tile for a new tile in the custom layout and keeps the page while Home is shown", async () => {
    await choose("View", "Add engine");

    await expectTiles({
      Board: { x: 214, y: 86, width: 527, height: 519 },
      Engine: { x: 214, y: 611, width: 527, height: 183 },
      Notation: { x: 747, y: 86, width: 527, height: 708 },
    });
    await expect(status()).toHaveText("Custom · 3 tiles");

    await choose("View", "Add engine");

    // Two engines need 546 pixels, so the column of the board takes 19 pixels from the notation.
    const custom = {
      Board: { x: 214, y: 86, width: 546, height: 519 },
      Engine: { x: 214, y: 611, width: 270, height: 183 },
      "Engine 2": { x: 490, y: 611, width: 270, height: 183 },
      Notation: { x: 766, y: 86, width: 508, height: 708 },
    };
    await expectTiles(custom);
    await expect(status()).toHaveText("Custom · 4 tiles");
    await browser.saveScreenshot(`${screenshots}/tiles-custom.png`);

    await entry("Home").click();
    await expect(browser.$("main h1")).toHaveText("Home");
    await entry("Tiles").click();

    await expect(status()).toHaveText("Custom · 4 tiles");
    await expectTiles(custom);
  });

  it("lays out all tiles again after Automatic in Layout", async () => {
    await title("Layout").click();
    const automatic = menu().$("aria/Automatic");
    await expect(automatic).toHaveAttribute("aria-checked", "false");

    await automatic.click();

    await expectTiles({
      Board: { x: 214, y: 86, width: 485, height: 445 },
      Engine: { x: 214, y: 537, width: 485, height: 126 },
      "Engine 2": { x: 214, y: 669, width: 485, height: 125 },
      Notation: { x: 705, y: 86, width: 569, height: 708 },
    });
    await expect(status()).toHaveText("Automatic · 4 tiles");
    await title("Layout").click();
    await expect(menu().$("aria/Automatic")).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await title("Layout").click();
    await expect(menu()).not.toExist();
  });

  it("stops a drag at the gap where the board reaches its minimum width", async () => {
    await startAgain();

    await dragGap(-600);

    await expectTiles({
      Board: { x: 214, y: 86, width: 230, height: 708 },
      Notation: { x: 450, y: 86, width: 824, height: 708 },
    });
    await expect(status()).toHaveText("Custom · 2 tiles");
  });
});
