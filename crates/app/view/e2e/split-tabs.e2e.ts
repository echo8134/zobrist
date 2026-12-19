import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { expect } from "@wdio/globals";
import { play } from "./board";
import { withDesktopApp } from "./desktop-session";
import { replyWithPlayerGames } from "./game-export";
import { nativeKey } from "./native-key";
import { nativeClick, nativePointer } from "./native-pointer";

type App = WebdriverIO.Browser;
type Target = ReturnType<App["$"]>;

const target = fileURLToPath(new URL("../../../../target", import.meta.url));
const screenshots = `${target}/e2e/split-tabs`;

const entry = (app: App, name: string) => app.$("nav").$(`aria/${name}`);
const pageTab = (app: App, name: string) =>
  app.$(`header [role="tab"][aria-label="${name}"]`);
const boardTab = (app: App, place: number) =>
  app.$(
    `header [role="tablist"] > :nth-child(${place} of :has(> [data-board-tab])) > [data-board-tab]`,
  );
const divider = (app: App) => app.$('[aria-label="Pane divider"]');
const pane = (app: App, side: "Left" | "Right") =>
  app.$(`main[aria-label="${side} pane"]`);
const heading = (app: App) => app.$("main:not([hidden]) h1");
const hint = (app: App, side: "left" | "right") =>
  app.$(`div=Place on ${side}`);
const actions = (app: App) => app.$('[role="menu"][aria-label="Tab actions"]');
const currentMove = 'section[aria-label="Notation"] ol [aria-current]';

/** The names of the tabs in the strip. The two halves of a pair make one entry with a bar between them. */
const strip = (app: App) =>
  app.execute(`
    const entries = [];
    for (const tab of document.querySelectorAll('header [role="tablist"] > div')) {
      const name = tab.querySelector('[role="tab"]').textContent;
      if (tab.dataset.half === "right") entries.push(entries.pop() + " | " + name);
      else entries.push(name);
    }
    return entries;
  `);

/** Real pointer input reaches the window after the driver's answer, so the strip gets a moment to follow. */
async function expectStrip(app: App, expected: string[]) {
  await app
    .waitUntil(async () => isDeepStrictEqual(await strip(app), expected), {
      timeout: 3000,
    })
    .catch(() => undefined);
  expect(await strip(app)).toEqual(expected);
}

/** The place of the selected tab in the strip, counted from 0. */
const selected = (app: App) =>
  app.execute(`
    return [...document.querySelectorAll('header [role="tab"]')].findIndex(
      (tab) => tab.getAttribute("aria-selected") === "true",
    );
  `);

/** A screen point on an element, at a share of its width. */
async function pointOn(app: App, element: Target, across = 0.5) {
  const point = await app.execute(
    `
    const { x, y, width, height } = arguments[0].getBoundingClientRect();
    return [screenX + x + width * arguments[1], screenY + y + height / 2].map(Math.floor).join(" ");
  `,
    await element.getElement(),
    across,
  );
  return String(point).split(" ");
}

/** A screen point at half the height of the window, at a share of its width. */
async function pointInWindow(app: App, across: number) {
  const point = await app.execute(
    'return [screenX + innerWidth * arguments[0], screenY + innerHeight / 2].map(Math.floor).join(" ");',
    across,
  );
  return String(point).split(" ");
}

/** Presses on an element, moves to a screen point, checks with the button held, and releases. */
async function drag(
  app: App,
  from: Target,
  to: string[],
  held: () => Promise<void>,
) {
  const start = await pointOn(app, from);
  try {
    nativePointer("move", ...start, "press", "1", "move", ...to);
    await held();
  } finally {
    nativePointer("release", "1");
  }
  // A drop that must change nothing has no sign to wait for.
  await app.pause(200);
}

async function resize(app: App, width: number) {
  await app.setWindowSize(width, 800);
  await app.waitUntil(
    async () => Number(await app.execute("return innerWidth;")) === width,
    { timeoutMsg: `Expected a window ${width} pixels wide` },
  );
}

describe("split tabs and the sidebar preview", function () {
  this.timeout(120_000);
  let work: string;
  beforeEach(() => {
    mkdirSync(screenshots, { recursive: true });
    work = mkdtempSync(`${target}/e2e/split-tabs-`);
  });
  afterEach(() => rmSync(work, { recursive: true, force: true }));

  it("keeps the initial Files page visible when opening a second one in the background", async () => {
    await withDesktopApp(work, async (app) => {
      await app.setWindowSize(1280, 800);
      await app.execute(
        'arguments[0].dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true }));',
        await entry(app, "Files").getElement(),
      );
      await expectStrip(app, ["Files", "Files"]);
      await expect(heading(app)).toHaveText("Files");
      await expect(app.$$("main:not([hidden])")).toBeElementsArrayOfSize(1);
    });
  });

  it("shows a first Lichess import in both My games panes", async () => {
    const profile = `${work}/io.github.echo8134.zobrist.nightly`;
    mkdirSync(profile, { recursive: true });
    writeFileSync(
      `${profile}/accounts.json`,
      JSON.stringify({
        lichess: {
          id: "rookexample",
          username: "RookExample",
          token: "fixture-only",
        },
      }),
    );
    await replyWithPlayerGames("games");
    await withDesktopApp(work, async (app) => {
      await app.setWindowSize(1280, 800);
      await entry(app, "My games").click();
      await app.execute(
        'arguments[0].dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true }));',
        await entry(app, "My games").getElement(),
      );
      await expectStrip(app, ["My games", "My games"]);
      await drag(
        app,
        app.$('header [role="tab"][aria-selected="false"]'),
        await pointInWindow(app, 0.8),
        () => expect(hint(app, "right")).toBeDisplayed(),
      );
      await expectStrip(app, ["My games | My games"]);
      const left = pane(app, "Left");
      await left.$("button=Import").click();
      await left
        .$('[role="menuitem"][aria-label="Import from Lichess"]')
        .click();
      await left.$("aria/From").setValue("2026-03-01");
      await left.$("aria/To").setValue("2026-03-03");
      await left.$("button=Import games").click();
      await expect(left.$("button=Lichess RookExample")).toBeDisplayed();
      await expect(
        pane(app, "Right").$("button=Lichess RookExample"),
      ).toBeDisplayed();
    });
  });

  it("refreshes My games while the player assigns a role in Files beside it", async () => {
    const profile = `${work}/io.github.echo8134.zobrist.nightly`;
    mkdirSync(profile, { recursive: true });
    const club = `${work}/Club.zobrist`;
    copyFileSync(
      `${target}/../crates/store/tests/fixtures/clean.zobrist`,
      club,
    );
    writeFileSync(`${profile}/databases.json`, JSON.stringify([club]));
    await withDesktopApp(work, async (app) => {
      await app.setWindowSize(1280, 800);
      await drag(
        app,
        entry(app, "My games"),
        await pointInWindow(app, 0.8),
        () => expect(hint(app, "right")).toBeDisplayed(),
      );
      await expectStrip(app, ["Files | My games"]);
      await expect(pane(app, "Right").$("p[role=status]")).toHaveText(
        expect.stringContaining("No collections here yet"),
      );
      await pane(app, "Left")
        .$('button[aria-label="Manage Club.zobrist"]')
        .click();
      await app.$('[role="menuitem"][aria-label="Use as"]').click();
      await app.$('[role="menuitemcheckbox"][aria-label="My games"]').click();
      await expect(pane(app, "Right").$("button=Club")).toBeDisplayed();
    });
  });

  it("keeps one preview for sidebar clicks until the player keeps a page or asks for a tab of its own", async () => {
    await withDesktopApp(work, async (app) => {
      await app.setWindowSize(1280, 800);
      for (const name of [
        "Events",
        "Engines",
        "Opening repertoire",
        "My games",
        "Tactics",
        "Settings",
      ]) {
        await entry(app, name).click();
        await expect(heading(app)).toHaveText(name);
        if (name === "Events")
          await app.execute(
            "document.querySelector('main[data-section=\"Events\"]').dataset.visit = 'first';",
          );
      }
      await expectStrip(app, ["Settings"]);
      await expect(pageTab(app, "Settings")).toHaveAttribute(
        "title",
        "Settings · Preview",
      );
      await entry(app, "Events").click();
      // The same page shows again, not a new one, so the player's place on it is kept.
      await expect(
        app.$('main[data-section="Events"]:not([hidden])'),
      ).toHaveAttribute("data-visit", "first");

      await app.$("header").$("aria/New board").click();
      await expect(boardTab(app, 1)).toHaveAttribute("aria-selected", "true");
      await play(app, "e2", "e4", "e4");
      await expectStrip(app, ["Events", "New game"]);
      await entry(app, "Engines").click();
      await expectStrip(app, ["Engines", "New game"]);
      await app.$("header").$("aria/Close Engines").click();
      await expectStrip(app, ["New game"]);
      await expect(app.$(`main[data-game] ${currentMove}`)).toHaveText("e4");

      await entry(app, "Events").click();
      await app.$("header").$("aria/Keep Events").click();
      await expect(pageTab(app, "Events")).toHaveAttribute("title", "Events");
      await expect(pageTab(app, "Events")).not.toHaveAttribute("data-preview");
      await entry(app, "Engines").click();
      await expectStrip(app, ["Events", "Engines", "New game"]);
      await expect(pageTab(app, "Engines")).toHaveAttribute("data-preview");
      await entry(app, "Events").click();
      await expectStrip(app, ["Events", "Engines", "New game"]);
      expect(await selected(app)).toBe(0);

      await nativeClick(app, pageTab(app, "Engines"), "double");
      await expect(pageTab(app, "Engines")).not.toHaveAttribute("data-preview");
      await entry(app, "Tactics").click();
      await expectStrip(app, ["Events", "Engines", "Tactics", "New game"]);
      await nativeClick(app, pageTab(app, "Tactics"), "right");
      await actions(app).$("aria/Keep tab").click();
      await expect(pageTab(app, "Tactics")).not.toHaveAttribute("data-preview");

      for (const name of ["Settings", "My games", "Opening repertoire"])
        await app.execute(
          'arguments[0].dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true }));',
          await entry(app, name).getElement(),
        );
      await expectStrip(app, [
        "Events",
        "Engines",
        "Tactics",
        "Settings",
        "My games",
        "Opening repertoire",
        "New game",
      ]);
      expect(await selected(app)).toBe(2);
      await expect(pageTab(app, "Settings")).not.toHaveAttribute(
        "data-preview",
      );
      await expect(heading(app)).toHaveText("Tactics");

      await resize(app, 720);
      await boardTab(app, 1).click();
      await expect(boardTab(app, 1)).toHaveAttribute("aria-selected", "true");
      expect(
        await app.execute(
          `
          const list = document.querySelector('header [role="tablist"]');
          const strip = list.getBoundingClientRect();
          const tab = arguments[0].getBoundingClientRect();
          const plus = arguments[1].getBoundingClientRect();
          return {
            stripScrolls: list.scrollWidth > list.clientWidth,
            selectedTabShows: Math.round(tab.left) >= Math.round(strip.left) && Math.round(tab.right) <= Math.round(strip.right),
            newBoardShows: Math.round(plus.right) <= innerWidth,
            windowScrolls: document.documentElement.scrollWidth > innerWidth,
          };
        `,
          await boardTab(app, 1).getElement(),
          await app.$("header").$("aria/New board").getElement(),
        ),
      ).toEqual({
        stripScrolls: true,
        selectedTabShows: true,
        newBoardShows: true,
        windowScrolls: false,
      });
      await app.saveScreenshot(`${screenshots}/narrow-strip.png`);
    });
  });

  it("shows two pairs with their own tabs and widths, and moves tabs between the halves", async () => {
    await withDesktopApp(work, async (app) => {
      await app.setWindowSize(1280, 800);
      await drag(
        app,
        entry(app, "Events"),
        await pointInWindow(app, 0.8),
        async () => {
          await expect(hint(app, "right")).toBeDisplayed();
          nativeKey("escape");
          await expect(hint(app, "right")).not.toExist();
        },
      );
      await expect(divider(app)).not.toExist();
      await expectStrip(app, ["Files"]);
      await expect(heading(app)).toHaveText("Files");

      await drag(app, entry(app, "Events"), await pointInWindow(app, 0.8), () =>
        expect(hint(app, "right")).toBeDisplayed(),
      );
      await expectStrip(app, ["Files | Events"]);
      await expect(pageTab(app, "Events")).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await expect(pane(app, "Left").$("h1")).toHaveText("Files");
      await expect(pane(app, "Right").$("h1")).toHaveText("Events");
      await expect(app.$("main[data-game]")).not.toExist();
      await expect(divider(app)).toHaveAttribute(
        "aria-valuetext",
        "Left pane 50%",
      );
      const narrowLeft = String(
        await app.execute(
          `
          const { x, y, width, height } = arguments[0].parentElement.getBoundingClientRect();
          return [screenX + x + width * 0.3, screenY + y + height / 2].map(Math.floor).join(" ");
        `,
          await divider(app).getElement(),
        ),
      ).split(" ");
      await drag(app, divider(app), narrowLeft, () =>
        expect(divider(app)).toHaveAttribute("aria-valuetext", "Left pane 30%"),
      );
      await app.saveScreenshot(`${screenshots}/files-and-events.png`);

      await app.$("header").$("aria/New board").click();
      await expect(boardTab(app, 1)).toHaveAttribute("aria-selected", "true");
      await play(app, "e2", "e4", "e4");
      await app.$("header").$("aria/New board").click();
      await expect(boardTab(app, 2)).toHaveAttribute("aria-selected", "true");
      await expectStrip(app, ["Files | Events", "New game", "New game"]);
      await expect(divider(app)).not.toExist();

      await drag(app, boardTab(app, 1), await pointInWindow(app, 0.8), () =>
        expect(hint(app, "right")).toBeDisplayed(),
      );
      await expectStrip(app, ["Files | Events", "New game | New game"]);
      const rightBoard = app.$('header [data-half="right"] > [data-board-tab]');
      await expect(rightBoard).toHaveAttribute("aria-selected", "true");
      await expect(rightBoard).toHaveAttribute(
        "aria-label",
        "New game, not saved",
      );
      await expect(divider(app)).toHaveAttribute(
        "aria-valuetext",
        "Left pane 50%",
      );
      await expect(app.$$("main cg-board")).toBeElementsArrayOfSize(2);
      await expect(pane(app, "Left").$(currentMove)).not.toExist();
      await expect(pane(app, "Right").$(currentMove)).toHaveText("e4");
      await app.saveScreenshot(`${screenshots}/two-pairs.png`);

      await nativeClick(app, pageTab(app, "Files"));
      await expect(pageTab(app, "Files")).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await expect(divider(app)).toHaveAttribute(
        "aria-valuetext",
        "Left pane 30%",
      );
      await expect(pane(app, "Left").$("h1")).toHaveText("Files");
      await expect(pane(app, "Right").$("h1")).toHaveText("Events");
      await expect(app.$("main[data-game]")).not.toExist();
      await nativeClick(app, boardTab(app, 1));
      await expect(divider(app)).toHaveAttribute(
        "aria-valuetext",
        "Left pane 50%",
      );
      await expect(pane(app, "Left")).toHaveAttribute("data-focused", "true");

      await play(app, "d2", "d4", "d4");
      await app.keys("ArrowLeft");
      await expect(pane(app, "Left").$(currentMove)).not.toExist();
      await expect(pane(app, "Right").$(currentMove)).toHaveText("e4");
      await app.keys("ArrowRight");
      await expect(pane(app, "Left").$(currentMove)).toHaveText("d4");

      await nativeClick(app, boardTab(app, 2), "right");
      expect(
        await actions(app)
          .$$('[role="menuitem"]')
          .map((item) => item.getText()),
      ).toEqual([
        "Place on left",
        "Place on right",
        "Swap sides",
        "Single view",
        "Close tab",
      ]);
      await actions(app).$("aria/Swap sides").click();
      await expect(pane(app, "Left").$(currentMove)).toHaveText("e4");
      await expect(pane(app, "Right").$(currentMove)).toHaveText("d4");
      await expect(pane(app, "Right")).toHaveAttribute("data-focused", "true");

      // The bar of icons is collapsed beside a pair, and a drop into a full pair leaves the board it replaces open.
      await drag(
        app,
        entry(app, "Engines"),
        await pointInWindow(app, 0.2),
        () => expect(hint(app, "left")).toBeDisplayed(),
      );
      await expectStrip(app, [
        "Files | Events",
        "Engines | New game",
        "New game",
      ]);
      await expect(pane(app, "Left").$("h1")).toHaveText("Engines");
      await expect(pane(app, "Right").$(currentMove)).toHaveText("d4");
      await nativeClick(app, boardTab(app, 2));
      await expect(divider(app)).not.toExist();
      await expect(app.$$("main cg-board")).toBeElementsArrayOfSize(1);
      await expect(app.$(`main[data-game] ${currentMove}`)).toHaveText("e4");

      await nativeClick(app, pageTab(app, "Engines"));
      await expect(pane(app, "Left").$("h1")).toHaveText("Engines");
      const closeBoard = app.$(
        'header [data-half="right"]:has(> [data-board-tab]) > [aria-label^="Close "]',
      );
      await closeBoard.click();
      await app.$("header").$("button=Keep").click();
      await expectStrip(app, [
        "Files | Events",
        "Engines | New game",
        "New game",
      ]);
      await closeBoard.click();
      await app.$("header").$("button=Close").click();
      await expectStrip(app, ["Files | Events", "Engines", "New game"]);
      await expect(divider(app)).not.toExist();
      await expect(heading(app)).toHaveText("Engines");

      // A tab that leaves its pair for another tab of the strip leaves its partner open.
      await drag(
        app,
        pageTab(app, "Events"),
        await pointOn(app, boardTab(app, 1), 0.75),
        () =>
          expect(
            app.$('header [data-drop="right"] > [data-board-tab]'),
          ).toExist(),
      );
      await expectStrip(app, ["Files", "New game | Events", "Engines"]);
      await expect(pane(app, "Left").$(currentMove)).toHaveText("e4");
      await expect(pane(app, "Right").$("h1")).toHaveText("Events");
      await expect(pageTab(app, "Events")).toHaveAttribute(
        "aria-selected",
        "true",
      );

      await drag(
        app,
        pageTab(app, "Engines"),
        await pointOn(app, app.$("header > div:first-child")),
        async () => {
          await expect(app.$("header [data-drop]")).not.toExist();
          await expect(hint(app, "left")).not.toExist();
          await expect(hint(app, "right")).not.toExist();
        },
      );
      await expectStrip(app, ["Files", "New game | Events", "Engines"]);
      await expect(pageTab(app, "Events")).toHaveAttribute(
        "aria-selected",
        "true",
      );

      await resize(app, 760);
      expect(
        await app.execute(`
          const [left, right] = ["Left", "Right"].map((side) =>
            document.querySelector('main[aria-label="' + side + ' pane"]').getBoundingClientRect(),
          );
          return {
            leftPaneShows: left.width >= 200,
            rightPaneShows: right.width >= 200,
            rightPaneEndsInWindow: Math.round(right.right) <= innerWidth,
            windowScrolls: document.documentElement.scrollWidth > innerWidth,
          };
        `),
      ).toEqual({
        leftPaneShows: true,
        rightPaneShows: true,
        rightPaneEndsInWindow: true,
        windowScrolls: false,
      });
      await app.saveScreenshot(`${screenshots}/narrow-pair.png`);
      await resize(app, 1280);

      await nativeClick(app, pageTab(app, "Events"), "right");
      await actions(app).$("aria/Single view").click();
      await expect(divider(app)).not.toExist();
      await expectStrip(app, ["Files", "Events", "Engines", "New game"]);
      await expect(heading(app)).toHaveText("Events");
    });
  });
});
