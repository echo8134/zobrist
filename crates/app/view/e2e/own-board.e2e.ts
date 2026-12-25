import { isDeepStrictEqual } from "node:util";
import { browser, expect } from "@wdio/globals";
import { nativeKey } from "./native-key";
import { nativePointer } from "./native-pointer";

const board = () => browser.$("main[data-game]").$("[data-chessboard]");

/** The middle of a square in pixels of the screen, for a board with White at the bottom. */
async function onScreen(square: string) {
  const place = await browser.execute(
    `const { x, y, width } = arguments[0].getBoundingClientRect();
     const middle = (index) => (index + 0.5) * (width / 8);
     return [
       screenX + x + middle("abcdefgh".indexOf(arguments[1][0])),
       screenY + y + middle(8 - Number(arguments[1][1])),
     ].map(Math.round).join(" ");`,
    await board().getElement(),
    square,
  );
  return String(place).split(" ");
}

/** Presses the left button on a piece and carries it to a square. */
async function carry(from: string, to: string) {
  const [start, end] = [await onScreen(from), await onScreen(to)];
  nativePointer("move", ...start, "press", "1");
  nativePointer("move", ...end);
}

async function drag(from: string, to: string) {
  await carry(from, to);
  nativePointer("release", "1");
}

async function click(square: string) {
  nativePointer("move", ...(await onScreen(square)), "click", "1", "1");
}

/** The moves of the notation, each without its number. */
async function moves() {
  const written: unknown = await browser.execute(
    `return [...document.querySelectorAll("main section[aria-label=Notation] ol button")]
       .map((move) => move.textContent);`,
  );
  return written as string[];
}

async function expectMoves(...expected: string[]) {
  await browser.waitUntil(
    async () => isDeepStrictEqual(await moves(), expected),
    { timeoutMsg: `Expected the moves ${expected.join(" ")}` },
  );
}

/** Waits until a piece lies still on a square. */
async function expectPiece(square: string, piece: string) {
  await browser.waitUntil(
    async () =>
      String(
        await browser.execute(
          `const { x, y, width } = arguments[0].getBoundingClientRect();
         const side = width / 8;
         const left = x + "abcdefgh".indexOf(arguments[1][0]) * side;
         const top = y + (8 - Number(arguments[1][1])) * side;
         return [...arguments[0].querySelectorAll("[data-id]:not([data-leaving])")].find((drawn) => {
           const place = drawn.getBoundingClientRect();
           return Math.abs(place.x - left) < 1 && Math.abs(place.y - top) < 1;
         })?.dataset.piece;`,
          await board().getElement(),
          square,
        ),
      ) === piece,
    { timeoutMsg: `Expected a ${piece} on ${square}` },
  );
}

describe("the board that Zobrist draws itself", () => {
  before(async () => {
    await browser.switchToWindow("main");
    await browser.$("nav").$("aria/Settings").click();
    await browser
      .$(
        '//main[not(@hidden)]//label[normalize-space()="Try the new board"]/input',
      )
      .click();
    await browser.$("header").$("aria/New board").click();
    await expect(board()).toBeDisplayed();
  });

  it("plays moves with real drags and clicks", async () => {
    await drag("e2", "e4");
    await expectMoves("e4");
    await click("e7");
    await expect(board().$("[data-mark=held]")).toHaveAttribute(
      "data-square",
      "e7",
    );
    await expect(board().$$("[data-mark=target]")).toBeElementsArrayOfSize(2);
    await click("e5");
    await expectMoves("e4", "e5");
    await expectPiece("e5", "black pawn");
  });

  it("brings a piece back from a square it cannot reach and after the right button", async () => {
    await drag("g1", "g4");
    await expectPiece("g1", "white knight");
    await carry("g1", "f3");
    nativePointer("click", "3", "1", "release", "1");
    await expectPiece("g1", "white knight");
    await expect(browser.$('[role="menu"]')).not.toExist();
    await expectMoves("e4", "e5");
  });

  it("shows no taken piece where the player wants no animations", async () => {
    // The driver cannot ask for reduced motion, which leaves the board without animations too.
    await browser.execute(
      `const still = new CSSStyleSheet();
       still.replaceSync("* { animation: none !important }");
       document.adoptedStyleSheets = [still];`,
    );
    await drag("f2", "f4");
    await drag("e5", "f4");
    await expectMoves("e4", "e5", "f4", "exf4");
    await expect(board().$("[data-leaving]")).toExist();
    await expect(board().$("[data-leaving]")).not.toBeDisplayed();
    await browser.execute(`document.adoptedStyleSheets = [];`);
  });

  it("asks for the piece of a promotion, and Escape takes the move back", async () => {
    const line = [
      ["g2", "g3", "g3"],
      ["f4", "g3", "fxg3"],
      ["b1", "c3", "Nc3"],
      ["g3", "h2", "gxh2"],
      ["e4", "e5", "e5"],
    ] as const;
    const played = ["e4", "e5", "f4", "exf4"];
    for (const [from, to, move] of line) {
      await drag(from, to);
      played.push(move);
      await expectMoves(...played);
    }
    const choice = (piece: string) =>
      browser.$("main[data-game]").$(`button[aria-label="${piece}"]`);
    await drag("h2", "g1");
    await expect(choice("Queen")).toBeDisplayed();
    nativeKey("escape");
    await expect(choice("Queen")).not.toExist();
    await expectPiece("h2", "black pawn");
    await drag("h2", "g1");
    await choice("Knight").click();
    await expectMoves(...played, "hxg1=N");
    await expectPiece("g1", "black knight");
  });
});
