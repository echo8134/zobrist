import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { browser, expect } from "@wdio/globals";
import { chooseBoardTool, expectMove, play } from "./board";
import { nativeKey } from "./native-key";

const move = (text: string) => browser.$("main aside ol").$(`button=${text}`);
const menu = () => browser.$('[role="menu"][aria-label="Move tools"]');

async function rightClick(target: ReturnType<typeof browser.$>) {
  const point = await browser.execute(
    `
    const rect = arguments[0].getBoundingClientRect();
    const x = Math.floor(rect.x + rect.width / 2);
    const y = Math.floor(rect.y + rect.height / 2);
    window.lastRightClick = null;
    window.addEventListener("contextmenu", event => { window.lastRightClick = event; }, { capture: true, once: true });
    return [screenX + x, screenY + y].join(" ");
  `,
    await target.getElement(),
  );
  execFileSync("python3", [
    fileURLToPath(new URL("./native-right-click.py", import.meta.url)),
    ...String(point).split(" "),
  ]);
  await browser.waitUntil(() =>
    browser.execute("return window.lastRightClick?.isTrusted === true"),
  );
}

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

  it("dismisses a right press outside without drawing or opening the native menu", async () => {
    await rightClick(move("e5"));
    await expect(menu()).toBeDisplayed();
    await rightClick(move("e4"));
    await expectMove(browser, "e4");
    await expect(menu()).toBeDisplayed();

    await rightClick(browser.$("main cg-board"));
    await expect(menu()).not.toExist();
    await expect(move("e4")).toBeFocused();
    await chooseBoardTool("Edit", "Copy PGN");
    await expect(browser.$("main output")).toHaveText("Copied PGN");
    await expect(
      browser.$$("main svg.cg-shapes circle"),
    ).toBeElementsArrayOfSize(0);
    await expectMove(browser, "e4");

    await rightClick(move("e4"));
    await expect(menu()).toBeDisplayed();
    await rightClick(browser.$("main aside div:has(> ol)"));
    await expect(menu()).not.toExist();
    expect(await nativeMenuPrevented()).toBe(true);
    await expect(move("e4")).toBeFocused();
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
    await expectMove(browser, "e4");
    expect(await nativeMenuPrevented()).toBe(true);
  });

  it("keeps the first menu inside the window when the move is near the right edge", async () => {
    await play(browser, "g1", "f3", "Nf3");
    await play(browser, "b8", "c6", "Nc6");
    await play(browser, "f1", "b5", "Bb5");
    await play(browser, "a7", "a6", "a6");
    await rightClick(move("a6"));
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
  });
});
