import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { browser, expect } from "@wdio/globals";
import {
  chooseBoardTool,
  expectBoard,
  play,
  startPositionWithWhiteAtBottom,
} from "./board";

const screenshots = fileURLToPath(
  new URL("../../../../target/e2e", import.meta.url),
);

type Rectangle = { x: number; y: number; width: number; height: number };
type Tiles = Record<string, Rectangle>;

const entry = (name: string) => browser.$("nav").$(`aria/${name}`);
/** A new tab stands at the right end, so the tabs of this file count from there. */
const tabFromRight = (place: number) =>
  browser.$(`header [role="tablist"] > :nth-last-child(${place}) [role="tab"]`);
const title = (name: string) => browser.$("main").$(`button=${name}`);
const menu = () => browser.$('main [role="menu"]');
// The menu row of a board tab also holds the line that says what was copied.
const status = () => browser.$("main output:last-of-type");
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

/** A refresh keeps the board tab and forgets the tiles and that the tab shows them. */
async function startAgain() {
  await browser.refresh();
  await tabFromRight(1).click();
  await choose("View", "Show as tiles");
  await expect(status()).toHaveText("Automatic · 2 tiles");
  await expectTiles(boardAndNotation);
}

describe("a board tab as tiles", () => {
  before(async () => {
    await browser.setWindowSize(1280, 800);
    mkdirSync(screenshots, { recursive: true });
    await browser.$("header").$("aria/New board").click();
  });

  it("shows the board at the left with 46 percent of the width and the notation at the right", async () => {
    await choose("View", "Show as tiles");

    await expect(status()).toHaveText("Automatic · 2 tiles");
    await expectTiles(boardAndNotation);
    await expect(tile("Board").$("cg-board")).toExist();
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
      "Turn the board",
      "---",
      "Board",
      "Notation",
      "---",
      "Add engine",
      "Add database",
      "Add endgame tablebase",
      "---",
      "Show as tiles",
    ]);
    for (const name of ["Board", "Notation", "Show as tiles"]) {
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
    await tabFromRight(1).click();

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

const board = () => browser.$("main cg-board");
/** Where the middle of a square lies from the middle of the board, with White at the bottom. */
async function fromMiddleOfBoard(square: string) {
  const squareSide = (await board().getSize("width")) / 8;
  return {
    x: Math.round(("abcdefgh".indexOf(square.charAt(0)) - 3.5) * squareSide),
    y: Math.round((4.5 - Number(square.charAt(1))) * squareSide),
  };
}
// The board works out the square under the pointer once per frame, so the pointer rests
// before the button goes up.
const oneFrame = 100;
/** Drags with the left button from the middle of one square to the middle of another. */
async function dragPiece(from: string, to: string) {
  await browser
    .action("pointer")
    .move({ origin: board(), ...(await fromMiddleOfBoard(from)) })
    .down()
    .move({
      origin: board(),
      ...(await fromMiddleOfBoard(to)),
      duration: oneFrame,
    })
    .pause(oneFrame)
    .up()
    .perform();
}
/**
 * The squares that carry a mark of the board, with White at the bottom. A mark counts only
 * while it is drawn, because the board component keeps the element of a mark that is gone.
 */
const marked = (mark: "last-move" | "selected" | "move-dest") =>
  inWindow<string[]>(
    `const board = document.querySelector("main cg-board").getBoundingClientRect();
    return [...document.querySelectorAll("main cg-board square." + arguments[0])]
      .map((mark) => mark.getBoundingClientRect())
      .filter(({ width }) => width > 0)
      .map(({ x, y }) => {
        const file = Math.round((x - board.x) / (board.width / 8));
        const rank = 8 - Math.round((y - board.y) / (board.height / 8));
        return "abcdefgh".charAt(file) + rank;
      })
      .sort();`,
    mark,
  );
async function clickSquare(square: string) {
  await board().click(await fromMiddleOfBoard(square));
}
/**
 * Clicks a piece of the side to move. The side changes only with the answer of Rust, so the
 * click is tried until the board shows where the piece may go.
 */
async function select(square: string, targets: string[]) {
  await browser.waitUntil(
    async () => {
      if ((await marked("selected")).length === 0) await clickSquare(square);
      return isDeepStrictEqual(await marked("move-dest"), targets);
    },
    {
      interval: 100,
      timeoutMsg: `The board does not show ${targets.join()} for ${square}`,
    },
  );
}
async function expectRectangle(selector: string, expected: Rectangle) {
  await browser
    .waitUntil(async () =>
      isDeepStrictEqual(await rectangleOf(selector), expected),
    )
    .catch(() => undefined);
  expect(await rectangleOf(selector)).toEqual(expected);
}
/** From now on every frame notes where the board stands, until the test takes the notes. */
const noteBoardFrames = () =>
  browser.execute(`
    window.boardFrames = [];
    const note = () => {
      const board = document.querySelector("main cg-board");
      if (!board || !window.boardFrames) return;
      const { y, width, height } = board.getBoundingClientRect();
      window.boardFrames.push({ y, width, height });
      requestAnimationFrame(note);
    };
    requestAnimationFrame(note);
  `);
const boardFrames = () =>
  inWindow<{ y: number; width: number; height: number }[]>(`
    const frames = window.boardFrames;
    window.boardFrames = undefined;
    return frames;
  `);
const boardTile = 'main section[aria-label="Board"]';
/** How far a control of a tile shows: 0 is hidden and 1 is shown. */
const shows = async (control: ReturnType<typeof tile>) =>
  Number((await control.getCSSProperty("opacity")).value);
const titles = () =>
  browser.$$('main button[aria-haspopup="menu"]').map((each) => each.getText());
const listed = () =>
  menu()
    .$$('[role="menuitem"], [role="menuitemcheckbox"], hr')
    .map(async (each) =>
      (await each.getTagName()) === "hr" ? "---" : each.getText(),
    );

const afterE4 = [
  "rnbqkbnr",
  "pppppppp",
  "........",
  "........",
  "....P...",
  "........",
  "PPPP.PPP",
  "RNBQKBNR",
];
const afterE5 = [
  "rnbqkbnr",
  "pppp.ppp",
  "........",
  "....p...",
  "....P...",
  "........",
  "PPPP.PPP",
  "RNBQKBNR",
];
const afterNf3 = [
  "rnbqkbnr",
  "pppp.ppp",
  "........",
  "....p...",
  "....P...",
  ".....N..",
  "PPPP.PPP",
  "RNBQKB.R",
];
// After 1. h4 g5 2. hxg5 h6 3. gxh6 a6 4. h7 a5 5. hxg8=N.
const afterPromotion = [
  "rnbqkbNr",
  ".ppppp..",
  "........",
  "p.......",
  "........",
  "........",
  "PPPPPPP.",
  "RNBQKBNR",
];
const afterPromotionWithBlackAtBottom = [
  "RNBKQBNR",
  ".PPPPPPP",
  "........",
  "........",
  ".......p",
  "........",
  "..ppppp.",
  "rNbkqbnr",
];
// After a drag of the gap by 200 pixels to the left and an engine under the board.
const withEngine = {
  Board: { x: 54, y: 86, width: 358, height: 519 },
  Engine: { x: 54, y: 611, width: 358, height: 183 },
  Notation: { x: 418, y: 86, width: 856, height: 708 },
};

describe("the board in its tile", () => {
  before(async () => {
    await browser.setWindowSize(1280, 800);
    // A refresh opens the icon bar and switches Show as tiles off.
    await browser.refresh();
    await browser.$("header").$("aria/Collapse the icon bar").click();
    await browser.$("header").$("aria/New board").click();
    await expect(board()).toBeDisplayed();
  });

  it("has no page Tiles, and View ends with Show as tiles, which is off on the board page of today", async () => {
    expect(
      await browser.$$("nav button").map((button) => button.getComputedLabel()),
    ).toEqual([
      "Home",
      "Files",
      "Databases",
      "Events",
      "Engines",
      "User",
      "Settings",
    ]);

    await title("View").click();

    expect(await listed()).toEqual([
      "Turn the board",
      "---",
      "Engines",
      "Comments",
      "Endgame tablebase",
      "Databases",
      "---",
      "Show as tiles",
    ]);
    const showAsTiles = menu().$("aria/Show as tiles");
    await expect(showAsTiles).toHaveAttribute("aria-checked", "false");
    await expect(showAsTiles.$("svg")).not.toExist();
    expect(await titles()).toEqual(["Game", "Edit", "View"]);
    expect(await rectangleOf("main aside")).toEqual({
      x: 960,
      y: 80,
      width: 320,
      height: 720,
    });
    expect(await rectangleOf("main cg-board")).toEqual({
      x: 168,
      y: 104,
      width: 672,
      height: 672,
    });
    expect(await tiles()).toEqual({});
  });

  it("shows the tab as the tiles Board and Notation, with the start position on the real board", async () => {
    await menu().$("aria/Show as tiles").click();

    await expectTiles({
      Board: { x: 54, y: 86, width: 558, height: 708 },
      Notation: { x: 618, y: 86, width: 656, height: 708 },
    });
    expect(await titles()).toEqual(["Game", "Edit", "View", "Layout"]);
    await expect(status()).toHaveText("Automatic · 2 tiles");
    // The line ends 20 pixels before the right edge of the window, as it did on the page.
    expect(await status().getLocation("x")).toBe(
      1260 - (await status().getSize("width")),
    );
    await expectBoard(startPositionWithWhiteAtBottom);
    expect(await rectangleOf("main cg-board")).toEqual({
      x: 85,
      y: 192,
      width: 496,
      height: 496,
    });
    await expect(tile("Board").$("cg-board")).toExist();
    await expect(tile("Notation")).toHaveText("Notation");
    await expect(browser.$("main aside")).not.toExist();
  });

  it("plays a dragged pawn on the board in the tile, and the arrow keys walk the game", async () => {
    await dragPiece("e2", "e4");

    await expectBoard(afterE4);
    expect(await marked("last-move")).toEqual(["e2", "e4"]);
    await expect(tile("Board").$("square.last-move")).toExist();
    // The board draws a move at once. A key walks the game only from the answer of Rust,
    // which also marks the tab.
    await expect(tabFromRight(1)).toHaveAttribute(
      "aria-label",
      "New game, not saved",
    );

    await browser.keys("ArrowLeft");
    await expectBoard(startPositionWithWhiteAtBottom);

    await browser.keys("ArrowRight");
    await expectBoard(afterE4);
  });

  it("gives the board the size of its tile during a drag at the gap, and two clicks play a move afterwards", async () => {
    const { x, y, width, height } = await rectangleOf(gapBesideBoard);
    const from = {
      x: Math.round(x + width / 2),
      y: Math.round(y + height / 2),
    };
    const pointer = () => browser.action("pointer", { id: "gap" });
    await pointer()
      .move(from)
      .down()
      .move({ x: from.x - 100, y: from.y, duration: 100 })
      .perform(true);

    // The button is still down.
    await expectTiles({
      Board: { x: 54, y: 86, width: 458, height: 708 },
      Notation: { x: 518, y: 86, width: 756, height: 708 },
    });
    await expectRectangle("main cg-board", {
      x: 83,
      y: 240,
      width: 400,
      height: 400,
    });

    await pointer()
      .move({ x: from.x - 200, y: from.y, duration: 100 })
      .up()
      .perform();

    await expectTiles({
      Board: { x: 54, y: 86, width: 358, height: 708 },
      Notation: { x: 418, y: 86, width: 856, height: 708 },
    });
    await expect(status()).toHaveText("Custom · 2 tiles");
    // The tile leaves 302 by 652 pixels inside its margins of 28. The board takes 296 of
    // them, which is 8 times 37, and stands in the middle of the tile at 233, 440.
    await expectRectangle("main cg-board", {
      x: 85,
      y: 292,
      width: 296,
      height: 296,
    });

    await select("e7", ["e5", "e6"]);
    await clickSquare("e5");

    await expectBoard(afterE5);
  });

  it("keeps the board square while a new tile glides in, and a dragged piece lands on its square afterwards", async () => {
    await noteBoardFrames();

    await choose("View", "Add engine");

    await expectTiles(withEngine);
    const frames = await boardFrames();
    expect(
      frames.filter(({ width, height }) => width !== 296 || height !== 296),
    ).toEqual([]);
    // The board keeps its size and goes up with the middle of its tile, frame by frame.
    expect(frames.at(0)?.y).toBe(292);
    expect(frames.at(-1)?.y).toBe(197.5);
    expect(frames.some((frame) => frame.y < 292 && frame.y > 197.5)).toBe(true);

    await select("g1", ["e2", "f3", "h3"]);
    await dragPiece("g1", "f3");

    await expectBoard(afterNf3);
    await expect(status()).toHaveText("Custom · 3 tiles");
  });

  it("shows Turn the board beside the close control of the tile, and it turns the board as View does", async () => {
    const turn = tile("Board").$("aria/Turn the board");
    await hover("Notation");
    await browser.waitUntil(async () => (await shows(turn)) === 0, {
      timeoutMsg: "Turn the board shows while the pointer is over another tile",
    });

    await hover("Board");

    for (const control of [turn, closeControl("Board")])
      await browser.waitUntil(async () => (await shows(control)) === 1, {
        timeoutMsg: "A control of the board tile does not show",
      });
    expect(
      await rectangleOf(`${boardTile} button[aria-label="Turn the board"]`),
    ).toEqual({ x: 362, y: 94, width: 20, height: 20 });
    expect(
      await rectangleOf(`${boardTile} button[aria-label="Close Board"]`),
    ).toEqual({ x: 384, y: 94, width: 20, height: 20 });
    await browser.saveScreenshot(`${screenshots}/tiles-board.png`);

    await turn.click();

    await expectBoard([
      "R.BKQBNR",
      "PPP.PPPP",
      "..N.....",
      "...P....",
      "...p....",
      "........",
      "ppp.pppp",
      "rnbkqbnr",
    ]);

    await choose("View", "Turn the board");

    await expectBoard(afterNf3);
  });

  it("shows a second board tab as the same tiles with its own game", async () => {
    await browser.$("header").$("aria/New board").click();

    await expectBoard(startPositionWithWhiteAtBottom);
    await expect(tabFromRight(1)).toHaveAttribute("aria-selected", "true");
    await expectTiles(withEngine);
    await expect(status()).toHaveText("Custom · 3 tiles");

    await tabFromRight(2).click();

    await expectBoard(afterNf3);
    await expectTiles(withEngine);
  });

  it("asks for the piece of a promotion over the board in the tile", async () => {
    await tabFromRight(1).click();
    await expectBoard(startPositionWithWhiteAtBottom);
    // The notation of the board page of today says when Rust has answered a move.
    await choose("View", "Show as tiles");
    for (const [from, to, move] of [
      ["h2", "h4", "h4"],
      ["g7", "g5", "g5"],
      ["h4", "g5", "hxg5"],
      ["h7", "h6", "h6"],
      ["g5", "h6", "gxh6"],
      ["a7", "a6", "a6"],
      ["h6", "h7", "h7"],
      ["a6", "a5", "a5"],
    ] as const)
      await play(browser, from, to, move);
    await choose("View", "Show as tiles");
    await expectTiles(withEngine);

    await dragPiece("h7", "g8");

    const chooser = tile("Board").$("fieldset");
    await expect(chooser).toBeDisplayed();
    // The choice starts on g8, the seventh of the files of 37 pixels.
    expect(await rectangleOf(`${boardTile} fieldset`)).toEqual({
      x: 85 + 6 * 37,
      y: 197.5,
      width: 37,
      height: 4 * 37,
    });

    await chooser.$("aria/Knight").click();

    await expect(chooser).not.toExist();
    await expectBoard(afterPromotion);
  });

  for (const [tool, field] of [
    ["Set up position…", "FEN"],
    ["Paste PGN…", "PGN text"],
  ] as const)
    it(`shows the board page of today during ${tool}, and the tiles are back afterwards`, async () => {
      await chooseBoardTool("Edit", tool);

      await expect(browser.$("main aside").$(`aria/${field}`)).toBeDisplayed();
      expect(await tiles()).toEqual({});
      expect(await titles()).toEqual(["Game", "Edit", "View"]);
      await title("View").click();
      const showAsTiles = menu().$("aria/Show as tiles");
      await expect(showAsTiles).toHaveAttribute("aria-checked", "true");
      await expect(showAsTiles).toBeDisabled();
      await title("View").click();

      await browser.$("main aside").$("aria/Cancel").click();

      await expectTiles(withEngine);
      await expect(status()).toHaveText("Custom · 3 tiles");
      await expectBoard(afterPromotion);
    });

  it("puts the line of a refused save between the menu row and the tiles", async () => {
    await chooseBoardTool("Game", "Save");

    await expect(browser.$('main [role="alert"]')).toHaveText(
      "Open a file on the page Files first.",
    );
    // The menu row ends at 80, and the line is 30 pixels high.
    expect(await rectangleOf('main [role="alert"]')).toEqual({
      x: 48,
      y: 80,
      width: 1232,
      height: 30,
    });
    await expectTiles({
      Board: { x: 54, y: 116, width: 358, height: 497 },
      Engine: { x: 54, y: 619, width: 358, height: 175 },
      Notation: { x: 418, y: 116, width: 856, height: 678 },
    });
    await browser.saveScreenshot(`${screenshots}/tiles-refused-save.png`);

    // The line goes with the next change of the game, and the tiles take its room again.
    await select("a5", ["a4"]);
    await clickSquare("a4");

    await expect(browser.$('main [role="alert"]')).not.toExist();
    await expectTiles(withEngine);
  });

  it("opens the form with the game data over the tiles", async () => {
    await chooseBoardTool("Game", "Edit game data…");

    await expect(browser.$("dialog:modal form")).toBeDisplayed();
    expect(await tiles()).toEqual(withEngine);

    await browser.$("dialog:modal form").$("button=Close").click();
    await expect(browser.$("dialog:modal")).not.toExist();
  });

  it("keeps the game while the tile Board is closed, and the keys still walk it", async () => {
    await hover("Board");
    await browser.waitUntil(
      async () => (await shows(closeControl("Board"))) === 1,
      { timeoutMsg: "The close control of the board does not show" },
    );
    await closeControl("Board").click();

    await expect(status()).toHaveText("Custom · 2 tiles");
    await expect(board()).not.toExist();

    await browser.keys("ArrowLeft");
    await choose("View", "Board");

    // The board is a column at the left edge again. The engine keeps its minimum width.
    await expectTiles({
      Board: { x: 54, y: 86, width: 456, height: 708 },
      Engine: { x: 516, y: 86, width: 270, height: 708 },
      Notation: { x: 792, y: 86, width: 482, height: 708 },
    });
    await expect(status()).toHaveText("Custom · 3 tiles");
    await expect(tile("Board").$("cg-board")).toExist();
    await expectBoard(afterPromotion);
    // The board measures itself while its tile fades in, and it has the size of the tile.
    await expectRectangle("main cg-board", {
      x: 82,
      y: 240,
      width: 400,
      height: 400,
    });
  });

  it("keeps the board square at every size while the tiles glide to the automatic layout", async () => {
    await noteBoardFrames();

    await choose("Layout", "Automatic");

    await expectTiles({
      Board: { x: 54, y: 86, width: 558, height: 576 },
      Engine: { x: 54, y: 668, width: 558, height: 126 },
      Notation: { x: 618, y: 86, width: 656, height: 708 },
    });
    const frames = await boardFrames();
    expect(
      frames.filter(({ width, height }) => width !== height || width % 8 !== 0),
    ).toEqual([]);
    expect(frames.at(0)?.width).toBe(400);
    expect(frames.at(-1)?.width).toBe(496);
    expect(frames.some((frame) => frame.width > 400 && frame.width < 496)).toBe(
      true,
    );
  });

  it("shows the board page of today again after Show as tiles, with the same position and side", async () => {
    await tile("Board").$("aria/Turn the board").click();
    await expectBoard(afterPromotionWithBlackAtBottom);

    await choose("View", "Show as tiles");

    await expectBoard(afterPromotionWithBlackAtBottom);
    expect(await tiles()).toEqual({});
    expect(await titles()).toEqual(["Game", "Edit", "View"]);
    expect(await rectangleOf("main aside")).toEqual({
      x: 960,
      y: 80,
      width: 320,
      height: 720,
    });
    expect(await rectangleOf("main cg-board")).toEqual({
      x: 168,
      y: 104,
      width: 672,
      height: 672,
    });
    await title("View").click();
    await expect(menu().$("aria/Show as tiles")).toHaveAttribute(
      "aria-checked",
      "false",
    );
    await title("View").click();
    await expect(menu()).not.toExist();
  });
});
