import { browser, expect } from "@wdio/globals";
import {
  chooseBoardTool,
  clickAt,
  expectMove,
  play,
  rightClick,
} from "./board";
import { nativeKey } from "./native-key";
import { choose, tile } from "./tiles";

const move = (text: string) =>
  browser.$("main section[aria-label=Notation] ol").$(`button=${text}`);
const menu = () => browser.$('[role="menu"][aria-label="Move tools"]');

const nativeMenuPrevented = () =>
  browser.execute("return window.lastRightClick.defaultPrevented");

describe("the move menu in the desktop window", () => {
  beforeEach(async () => {
    await browser.switchToWindow("main");
    await browser.$("header").$("aria/New board").click();
    await play(browser, "e2", "e4", "e4");
    await play(browser, "e7", "e5", "e5");
  });

  afterEach(() => nativeKey("escape"));

  it("replaces the move menu with the square or tile menu without drawing or opening the native menu", async () => {
    await rightClick(move("e5"));
    await expect(menu()).toBeDisplayed();
    await rightClick(move("e4"));
    await expectMove(browser, "e5");
    await expect(menu()).toBeDisplayed();

    await rightClick(browser.$("main cg-board"));
    await expect(menu()).not.toExist();
    const squareMenu = browser.$('[role="menu"][aria-label="Board tools"]');
    await expect(squareMenu).toBeFocused();
    expect(await nativeMenuPrevented()).toBe(true);
    nativeKey("escape");
    await expect(squareMenu).not.toExist();
    await chooseBoardTool("Edit", "Copy PGN");
    await expect(browser.$("main output")).toHaveText("Copied PGN");
    await expect(
      browser.$$("main svg.cg-shapes circle"),
    ).toBeElementsArrayOfSize(0);
    await expectMove(browser, "e5");

    await rightClick(move("e4"));
    await expect(menu()).toBeDisplayed();
    await rightClick(
      browser.$("main section[aria-label=Notation] div:has(> ol)"),
    );
    await expect(menu()).not.toExist();
    expect(await nativeMenuPrevented()).toBe(true);
    await expect(browser.$('[role="menu"][aria-label="Tile"]')).toBeFocused();
    await expectMove(browser, "e5");
  });

  it("focuses the current move after Undo closes the move menu", async () => {
    await rightClick(move("e5"));
    await expect(menu()).toBeDisplayed();
    await browser.keys(["Control", "z"]);
    await expectMove(browser, "e4");
    await expect(menu()).not.toExist();
    expect(
      await browser.execute(`
      const focused = document.activeElement;
      return focused.tagName === "BUTTON" ? focused.textContent : focused.localName;
    `),
    ).toBe("e4");
  });

  it("opens the app menu and suppresses the native menu on a real right-click", async () => {
    await rightClick(move("e4"));
    await expect(menu()).toBeDisplayed();
    await expectMove(browser, "e5");
    await expect(menu().$("aria/Close tile")).toBeEnabled();
    expect(await nativeMenuPrevented()).toBe(true);
  });

  it("keeps the first menu inside the window when the move is near the right edge", async () => {
    await play(browser, "g1", "f3", "Nf3");
    await play(browser, "b8", "c6", "Nc6");
    await play(browser, "f1", "b5", "Bb5");
    await play(browser, "a7", "a6", "a6");
    const gap = browser.$('main hr[aria-label="Resize tile widths"]');
    await gap.click();
    await browser.keys("End");
    await expect(tile("Notation")).toHaveSize({ width: 230, height: 708 });
    await rightClick(move("Nf3"));
    await expect(menu()).toBeDisplayed();
    expect(
      await browser.execute(
        `
      const rect = arguments[0].getBoundingClientRect();
      return {
        wouldOverflowAtPointer: window.lastRightClick.clientX + rect.width > innerWidth,
        inside: rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight,
      };
    `,
        await menu().getElement(),
      ),
    ).toEqual({ wouldOverflowAtPointer: true, inside: true });
    nativeKey("escape");
    await expect(menu()).not.toExist();
    await choose("Layout", "Arrange automatically");
  });

  it("keeps a selected knight when the board menu is dismissed and replaces a move menu on another right click", async () => {
    const board = tile("Board").$("cg-board");
    const side = (await board.getSize("width")) / 8;
    await clickAt(board, {
      x: Math.round(2.5 * side),
      y: Math.round(3.5 * side),
    });
    await rightClick(board);
    const squareMenu = browser.$('[role="menu"][aria-label="Board tools"]');
    await expect(squareMenu.$("button:last-child")).toHaveText("Close tile");
    nativeKey("escape");
    await expect(squareMenu).not.toExist();
    await clickAt(board, {
      x: Math.round(1.5 * side),
      y: Math.round(1.5 * side),
    });
    await expectMove(browser, "Nf3");
    await rightClick(tile("Notation").$("button=e4"));
    await expect(menu()).toBeDisplayed();
    await rightClick(board);
    await expect(menu()).not.toExist();
    expect(await squareMenu.$$("button").map((item) => item.getText())).toEqual(
      ["Flip board", "Board appearance…", "Close tile"],
    );
    await expect(
      browser.$$("main svg.cg-shapes circle"),
    ).toBeElementsArrayOfSize(0);
    await expectMove(browser, "Nf3");
  });

  it("closes the board from its menu and reopens it at the same move", async () => {
    await rightClick(tile("Board").$("cg-board"));
    const squareMenu = browser.$('[role="menu"][aria-label="Board tools"]');
    await squareMenu.$("aria/Close tile").click();
    await expect(tile("Board")).not.toExist();
    await expect(squareMenu).not.toExist();
    await expectMove(browser, "e5");

    await choose("View", "Board");
    await expect(tile("Board").$("cg-board")).toBeDisplayed();
    await expectMove(browser, "e5");
    await expect(tile("Board").$("square.last-move")).toExist();
  });

  it("closes just the clicked tile from the move menu or a tile background", async () => {
    await rightClick(tile("Notation").$("button=e4"));
    await expect(menu()).toBeDisplayed();
    await expectMove(browser, "e5");
    const close = '[role="menuitem"][aria-label="Close tile"]:last-child';
    await menu().$(close).click();
    await expect(tile("Notation")).not.toExist();
    await expect(tile("Board").$("cg-board")).toBeDisplayed();
    await expect(menu()).not.toExist();

    await chooseBoardTool("View", "Notation");
    await expectMove(browser, "e5");
    await rightClick(tile("Notation").$("div:has(> ol)"));
    const tileMenu = browser.$('[role="menu"][aria-label="Tile"]');
    await expect(tileMenu).toBeDisplayed();
    expect(await nativeMenuPrevented()).toBe(true);
    await tileMenu.$(close).click();
    await expect(tile("Notation")).not.toExist();
    await expect(tile("Board").$("cg-board")).toBeDisplayed();
  });
});
