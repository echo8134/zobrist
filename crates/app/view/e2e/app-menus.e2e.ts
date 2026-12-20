import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect } from "@wdio/globals";
import { visitPage } from "./desktop-session";
import { nativeKey } from "./native-key";
import { nativeClick } from "./native-pointer";
import { inWindow } from "./tiles";

const screenshots = fileURLToPath(
  new URL("../../../../target/e2e", import.meta.url),
);

// A release changes only the version line of the root manifest, so the expected value comes
// from there and not from a literal.
const version = /\[workspace\.package\][^[]*?^version = "([^"]+)"$/m.exec(
  readFileSync(new URL("../../../../Cargo.toml", import.meta.url), "utf8"),
)?.[1];
if (version === undefined) {
  throw new Error("[workspace.package] of the root manifest sets no version");
}

// The menu row is no part of the header, so the tabs keep the header to themselves.
const row = "div:has(+ header)";
const title = (app: WebdriverIO.Browser, name: string) =>
  app.$(`${row} button[aria-haspopup="menu"][aria-label="${name}"]`);
const menu = (app: WebdriverIO.Browser, name: string) =>
  app.$(`${row} [role="menu"][aria-label="${name}"]`);
const entry = (app: WebdriverIO.Browser, name: string, entryName: string) =>
  menu(app, name).$(`[role^="menuitem"][aria-label="${entryName}"]`);
/** The entries of an open application menu, with `---` for a separator. */
const listed = (app: WebdriverIO.Browser, name: string) =>
  menu(app, name)
    .$$('[role="menuitem"], [role="menuitemcheckbox"], hr')
    .map(async (each) =>
      (await each.getTagName()) === "hr" ? "---" : each.getText(),
    );
const boardTabs = (app: WebdriverIO.Browser) =>
  app.$$("header [role=tab][data-board-tab]");
const plusButton = (app: WebdriverIO.Browser) =>
  app.$("header").$("aria/New board");
const heading = (app: WebdriverIO.Browser) => app.$("main:not([hidden]) h1");

async function pairBoards(app: WebdriverIO.Browser) {
  await nativeClick(
    app,
    app.$('header [data-board-tab][aria-selected="false"]'),
    "right",
  );
  await app
    .$('[role="menu"][aria-label="Tab actions"]')
    .$("aria/New split view with current tab")
    .click();
  await expect(app.$('[aria-label="Pane divider"]')).toBeDisplayed();
}

const filesPane = (app: WebdriverIO.Browser, side: "Left" | "Right") =>
  app.$(`main[data-files][aria-label="${side} pane"]`);

/** Files on both sides: View splits the first Files view, and File turns the choice beside it into Files. */
async function splitFiles(app: WebdriverIO.Browser) {
  await title(app, "View").click();
  await entry(app, "View", "Split view").click();
  await expect(app.$('main[aria-label="Choose a view"]')).toBeDisplayed();
  await title(app, "File").click();
  await entry(app, "File", "Open…").click();
  await expect(filesPane(app, "Left")).toBeDisplayed();
  await expect(filesPane(app, "Right")).toBeDisplayed();
}

function onFiles(
  description: string,
  check: (app: WebdriverIO.Browser) => Promise<void>,
) {
  it(description, async () => {
    const work = mkdtempSync(
      fileURLToPath(new URL("../../../../target/app-menus-", import.meta.url)),
    );
    try {
      await visitPage(work, "Files", async (app) => {
        await expect(heading(app)).toHaveText("Files");
        await check(app);
      });
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
}

describe("the application menus", () => {
  onFiles(
    "starts a board from File as the plus button does, and File leads to the control that opens files",
    async (app) => {
      expect(
        await app
          .$$(`${row} button[aria-haspopup="menu"]`)
          .map((each) => each.getText()),
      ).toEqual(["File", "View", "Help"]);
      await expect(app.$(`${row} [role="menu"]`)).not.toExist();

      await title(app, "File").click();
      await expect(title(app, "File")).toHaveAttribute("aria-expanded", "true");
      expect(await listed(app, "File")).toEqual(["New board", "Open…"]);
      await entry(app, "File", "New board").click();

      await expect(menu(app, "File")).not.toExist();
      await expect(app.$("main cg-board")).toBeDisplayed();
      await expect(boardTabs(app)).toBeElementsArrayOfSize(1);
      await plusButton(app).click();
      await expect(boardTabs(app)).toBeElementsArrayOfSize(2);
      expect(await boardTabs(app).map((tab) => tab.getText())).toEqual([
        "New game",
        "New game",
      ]);
      expect(
        await boardTabs(app).map((tab) => tab.getAttribute("aria-selected")),
      ).toEqual(["false", "true"]);

      await title(app, "File").click();
      await entry(app, "File", "Open…").click();

      await expect(menu(app, "File")).not.toExist();
      await expect(heading(app)).toHaveText("Files");
      await expect(boardTabs(app)).toBeElementsArrayOfSize(2);
      const actions = app.$(
        'main:not([hidden]) [role="toolbar"][aria-label="Files"]',
      );
      const open = actions.$("button=Open");
      await expect(open).toBeFocused();
      nativeKey("enter");
      await expect(open).toHaveAttribute("aria-expanded", "true");
      await expect(actions.$("button=Open file…")).toBeEnabled();
      await expect(actions.$("button=Open folder…")).toBeEnabled();
      nativeKey("escape");
      await expect(open).toHaveAttribute("aria-expanded", "false");
    },
  );

  onFiles(
    "goes on from File in the Files pane that has the focus",
    async (app) => {
      await splitFiles(app);
      // The view that File chose takes the focus, so its own control goes on.
      await expect(filesPane(app, "Right").$("button=Open")).toBeFocused();

      for (const side of ["Left", "Right", "Left"] as const) {
        const other = side === "Left" ? "Right" : "Left";
        await filesPane(app, side)
          .$('button[aria-label="Search files"]')
          .click();
        await expect(filesPane(app, side)).toHaveAttribute(
          "data-focused",
          "true",
        );
        await title(app, "File").click();
        await entry(app, "File", "Open…").click();

        await expect(filesPane(app, side).$("button=Open")).toBeFocused();
        await expect(filesPane(app, side)).toHaveAttribute(
          "data-focused",
          "true",
        );
        await expect(filesPane(app, other)).not.toHaveAttribute("data-focused");
      }
    },
  );

  onFiles(
    "reaches Open from File while a narrow Files pane searches, and keeps the search",
    async (app) => {
      await splitFiles(app);
      const left = filesPane(app, "Left");
      const open = left.$("button=Open");
      const search = left.$('input[aria-label="Search files"]');
      await left.$('button[aria-label="Search files"]').click();
      await search.setValue("test");

      // One row of tools below 435px of pane width, and two rows below 300px.
      for (const width of [1000, 720]) {
        await app.setWindowSize(width, 600);
        await app.waitUntil(
          async () =>
            (await inWindow<number>(app, "return innerWidth;")) === width,
          { timeoutMsg: `The window does not get ${width}px wide` },
        );
        await search.click();
        await title(app, "File").click();
        await entry(app, "File", "Open…").click();

        await expect(open).toBeFocused();
        await expect(search).toHaveValue("test");
        await expect(search).toBeDisplayed();
        await expect(left.$("button*=All files")).toBeDisplayed();
      }
      nativeKey("enter");
      await expect(open).toHaveAttribute("aria-expanded", "true");
      await expect(left.$("button=Open file…")).toBeEnabled();
      await expect(left.$("button=Open folder…")).toBeEnabled();
      nativeKey("escape");
      await expect(open).toHaveAttribute("aria-expanded", "false");
      await expect(search).toHaveValue("test");
    },
  );

  onFiles(
    "toggles the icon bar from View in a split view, and the menus of a board act on that board alone",
    async (app) => {
      await plusButton(app).click();
      await plusButton(app).click();
      await pairBoards(app);
      const left = app.$('main[aria-label="Left pane"]');
      const right = app.$('main[aria-label="Right pane"]');
      expect(await app.$("nav").getSize("width")).toBe(208);

      await title(app, "View").click();
      expect(await listed(app, "View")).toEqual([
        "Icon bar",
        "---",
        "Single view",
      ]);
      const iconBar = entry(app, "View", "Icon bar");
      expect(await iconBar.getComputedRole()).toBe("menuitemcheckbox");
      await expect(iconBar).toHaveAttribute("aria-checked", "true");
      await iconBar.click();

      await expect(menu(app, "View")).not.toExist();
      await expect(app.$("header").$("aria/Open the icon bar")).toBeDisplayed();
      expect(await app.$("nav").getSize("width")).toBe(48);
      await expect(app.$('[aria-label="Pane divider"]')).toBeDisplayed();

      await right.$("button=View").click();
      await right.$('[role="menu"]').$("aria/Comments").click();
      await expect(right.$('section[aria-label="Comments"]')).toBeDisplayed();
      await expect(left.$('section[aria-label="Comments"]')).not.toExist();
      await left.$("button=Layout").click();
      await left.$('[role="menu"]').$("aria/Compare below board").click();
      await expect(left.$('section[aria-label="Database"]')).toBeDisplayed();
      await expect(right.$('section[aria-label="Database"]')).not.toExist();

      await title(app, "View").click();
      await expect(iconBar).toHaveAttribute("aria-checked", "false");
      await iconBar.click();

      await expect(
        app.$("header").$("aria/Collapse the icon bar"),
      ).toBeDisplayed();
      expect(await app.$("nav").getSize("width")).toBe(208);
      await expect(app.$('[aria-label="Pane divider"]')).toBeDisplayed();
      await expect(right.$('section[aria-label="Comments"]')).toBeDisplayed();
      await expect(left.$('section[aria-label="Database"]')).toBeDisplayed();
    },
  );

  onFiles(
    "opens Help with the keyboard, shows the shortcuts and the version, and Escape returns the focus to Help",
    async (app) => {
      const help = title(app, "Help");
      await app.execute("arguments[0].focus()", await help.getElement());
      nativeKey("enter");

      await expect(help).toHaveAttribute("aria-expanded", "true");
      const versionLine = entry(app, "Help", `Version ${version}`);
      await expect(versionLine).toBeDisplayed();
      await expect(versionLine).toBeDisabled();
      expect(await listed(app, "Help")).toEqual([
        "Keyboard shortcuts",
        "---",
        `Version ${version}`,
      ]);
      nativeKey("escape");
      await expect(help).toHaveAttribute("aria-expanded", "false");
      await expect(menu(app, "Help")).not.toExist();
      await expect(help).toBeFocused();

      nativeKey("enter");
      await expect(menu(app, "Help")).toBeFocused();
      nativeKey("down");
      await expect(entry(app, "Help", "Keyboard shortcuts")).toBeFocused();
      nativeKey("enter");

      const reference = app.$('dialog:modal[aria-label="Keyboard shortcuts"]');
      await expect(reference).toBeDisplayed();
      await expect(menu(app, "Help")).not.toExist();
      await expect(reference.$("h2=Focused board")).toBeDisplayed();
      await expect(reference.$("dt=Open game data")).toBeDisplayed();
      await expect(reference.$("kbd=F2")).toBeDisplayed();
      nativeKey("escape");
      await expect(reference).not.toExist();
      await expect(help).toBeFocused();
    },
  );

  onFiles(
    "keeps the menu row above the tabs and the tools of a board in a narrow window with many tabs",
    async (app) => {
      mkdirSync(screenshots, { recursive: true });
      for (let board = 1; board <= 4; board += 1) await plusButton(app).click();
      await expect(boardTabs(app)).toBeElementsArrayOfSize(4);
      await pairBoards(app);
      await app.setWindowSize(720, 600);
      await app.waitUntil(
        async () => (await inWindow<number>(app, "return innerWidth;")) === 720,
        { timeoutMsg: "The window does not get narrower" },
      );

      expect(
        await inWindow<Record<string, number>>(
          app,
          `const box = (selector) => document.querySelector(selector).getBoundingClientRect();
          const row = box(arguments[0]);
          const header = box("header");
          return {
            rowTop: row.top,
            rowBottom: row.bottom,
            rowWidth: row.width,
            headerTop: header.top,
            headerBottom: header.bottom,
            boardToolsTop: box("main:not([hidden]) > div:has(> output)").top,
            helpBeyondWindow: Math.max(0, box(arguments[0] + ' button[aria-label="Help"]').right - innerWidth),
          };`,
          row,
        ),
      ).toEqual({
        rowTop: 0,
        rowBottom: 24,
        rowWidth: 720,
        headerTop: 24,
        headerBottom: 64,
        boardToolsTop: 64,
        helpBeyondWindow: 0,
      });
      await expect(app.$('[aria-label="Pane divider"]')).toBeDisplayed();
      await expect(plusButton(app)).toBeDisplayed();

      await title(app, "View").click();
      expect(await listed(app, "View")).toEqual([
        "Icon bar",
        "---",
        "Single view",
      ]);
      // The open menu hangs over the tabs, and nothing of the header covers its entries.
      expect(
        await inWindow<boolean[]>(
          app,
          `return [...document.querySelectorAll(arguments[0] + ' [role="menu"] button')].map((entry) => {
            const { x, y, width, height } = entry.getBoundingClientRect();
            return entry.contains(document.elementFromPoint(x + width / 2, y + height / 2));
          });`,
          row,
        ),
      ).toEqual([true, true]);
      await app.saveScreenshot(`${screenshots}/app-menus-narrow.png`);
      await app.keys("Escape");
      await expect(menu(app, "View")).not.toExist();
      await expect(title(app, "View")).toBeFocused();
    },
  );
});
