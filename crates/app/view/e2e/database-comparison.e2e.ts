import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "@wdio/globals";
import {
  expectNumbers,
  fixture,
  importFixture,
  shareCollections,
  table,
} from "./collection-games";
import { expectText } from "./expect-text";
import { importPgn } from "./file-picker";
import { documentTab } from "./library";
import { nativeKey } from "./native-key";
import { nativeClick, resizeUnderPointer } from "./native-pointer";
import { removeFolder } from "./remove-folder";
import { choose, tile } from "./tiles";

describe("comparing collections", () => {
  let directory: string;
  let browse: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "zobrist-games-"));
    browse = join(directory, "Browse.zobrist");
  });
  afterEach(() => removeFolder(directory));

  const onCollection = (check: (app: WebdriverIO.Browser) => Promise<void>) =>
    importFixture(directory, browse, check);
  const onPair = shareCollections(true);

  it("compares two collections and opens the grouped game at the matched position", async () => {
    await onPair(async (app, _browse, _other) => {
      await app.$("header").$("aria/New board").click();
      await app.$('main:not([hidden]) button[aria-label="Compare"]').click();
      const pane = app.$('section[aria-label="Database comparison"]');
      const matrix = pane.$('table[aria-label="Move comparison"]');
      await expect(
        matrix.$('button[aria-label="Browse, e4, 1 game"]'),
      ).toHaveText("25%");
      await pane.$('button[aria-label="Show counts"]').click();
      await expect(
        matrix.$('button[aria-label="Other, e4, 1 game"]'),
      ).toHaveText("1");
      await matrix.$('button[aria-label="Show games from Other"]').click();
      await expect(
        pane.$$('table[aria-label="Matching games"] tbody tr'),
      ).toBeElementsArrayOfSize(4);
      const headers = () =>
        pane
          .$$('table[aria-label="Matching games"] th')
          .map((cell) => cell.getComputedLabel());
      expect(await headers()).toEqual([
        "White",
        "Black",
        "Preview",
        "Next",
        "Result",
        "Date",
        "Event",
        "Sources",
      ]);
      await pane.$("button=All").click();
      await expectNumbers(app, [1, 2, 3, 4]);
      await pane.$('button[aria-label="Back to comparison"]').click();
      await matrix.$('button[aria-label="Play e4"]').click();
      await expect(matrix.$('button[aria-label="Play e5"]')).toBeDisplayed();
      await matrix.$('button[aria-label="Browse, e5, 1 game"]').click();
      const rows = pane.$('table[aria-label="Matching games"]');
      await expect(rows.$$("tbody tr")).toBeElementsArrayOfSize(1);
      expect(await headers()).toEqual([
        "Players",
        "Preview",
        "Next",
        "Result",
        "Sources",
      ]);
      await expect(rows.$$("tbody td")).toBeElementsArrayOfSize(5);
      await expect(rows.$("tbody td:nth-child(3)")).toHaveText("e5");
      await expect(rows.$("tbody td:nth-child(4)")).toHaveText("1-0");
      await rows.$('button[aria-label="Preview Ada – Ben"]').click();
      const preview = pane.$('aside[aria-label="Game preview"]');
      const current = () => preview.$('button[aria-current="step"]');
      await expectText(() => current(), "1. e4");
      await app.keys("ArrowRight");
      await expectText(() => current(), "1... e5");
      nativeKey("escape");
      await expect(preview).not.toExist();
      await expect(
        app.$$('header [role="tab"][data-board-tab]'),
      ).toBeElementsArrayOfSize(1);
      await expectText(
        () => tile("Notation", app).$('ol button[aria-current="true"]'),
        "e4",
      );
      await expect(matrix.$('button[aria-label="Play e5"]')).toBeDisplayed();
      await expect(rows.$("button=Browse")).toBeDisplayed();
      await expect(rows.$("button=Other")).toBeDisplayed();
      await resizeUnderPointer(app, 800, 720);
      await expect(matrix).not.toBeDisplayed();
      await app
        .$('main:not([hidden]) button[aria-label="Database options"]')
        .click();
      await app
        .$('[role="menu"][aria-label="Database options"]')
        .$("button=Choose comparison sources…")
        .click();
      await expect(
        pane.$('fieldset[aria-label="Choose comparison sources"]'),
      ).toBeDisplayed();
      nativeKey("escape");
      await app.setWindowSize(1280, 800);
      await expect(
        pane.$('fieldset[aria-label="Choose comparison sources"]'),
      ).not.toBeDisplayed();
      await expect(matrix).toBeDisplayed();
      await expect(rows.$$("tbody tr")).toBeElementsArrayOfSize(1);
      const boards = () => app.$$('header [role="tab"][data-board-tab]');
      await expect(boards()).toBeElementsArrayOfSize(1);
      await nativeClick(
        app,
        rows.$('button[aria-label="Select Ada – Ben"]'),
        "double",
      );
      await expect(boards()).toBeElementsArrayOfSize(2);
      await expectText(
        () => app.$('header [data-board-tab][aria-selected="true"]'),
        "Ada - Ben",
      );
      const notation = app.$(
        'main:not([hidden]) section[aria-label="Notation"]',
      );
      await expect(notation.$("h2")).toHaveAttribute("title", "Ada – Ben");
      await expect(notation).toHaveText(/Harbor Open/);
      expect(
        await app.execute(
          'return document.querySelector("main:not([hidden]) output").parentElement.innerText.includes("Harbor Open")',
        ),
      ).toBe(false);
      await expectText(
        () => app.$('main:not([hidden]) button[aria-current="true"]'),
        "e4",
      );
      await expect(app.$('button[aria-label="Play e5"]')).toBeDisplayed();
    });
  });

  it("appends a native copy and keeps the selected move while results refresh", async () => {
    await onCollection(async (app) => {
      const original = readFileSync(browse);
      const other = join(directory, "Other.zobrist");
      await importPgn(app, fixture, other);
      await documentTab(app, browse).click();
      await nativeClick(app, app.$(`${table} tbody td:nth-child(2)`), "double");
      // Looked up before the board shows, the visible page would stay the page behind it.
      await app.$('main:not([hidden]) button[aria-label="Compare"]').click();
      const board = app.$("main:not([hidden])");
      const matrix = board.$('table[aria-label="Move comparison"]');
      await matrix.$("button=Other").click();
      const single = board.$('section[aria-label="Databases"]');
      await single.$("aria/Games after e4").click();
      await expect(single).toHaveText(/e4 · 1 game/);
      await choose("Game", "Save as new game", app);
      const dialog = board.$("dialog[open]");
      const target = dialog.$('select[aria-label="Destination database"]');
      await expect(target.$("option:disabled")).toHaveValue(browse);
      await app.execute(
        `const select = arguments[0];
         select.value = arguments[1];
         select.dispatchEvent(new Event("change", { bubbles: true }));`,
        await target.getElement(),
        other,
      );
      await dialog.$("button=Add game").click();
      await expect(single).toHaveText(/e4 · 2 games/);
      await single.$("aria/Back to comparison").click();
      await expect(matrix.$("aria/Other, e4, 2 games")).toBeDisplayed();
      expect(readFileSync(browse)).toEqual(original);
    });
  });

  it("compares separate year ranges in one tile and labels only matching copies", async () => {
    await onPair(async (app, browse, other) => {
      await app.$("header").$("aria/New board").click();
      await app.$('main:not([hidden]) button[aria-label="Compare"]').click();
      const board = app.$("main:not([hidden])");
      const pane = board.$('section[aria-label="Database comparison"]');
      const matrix = pane.$('table[aria-label="Move comparison"]');
      const filter = matrix.$('button[aria-label="Filter Other by year"]');
      await filter.click();
      const form = matrix.$('fieldset[aria-label="Filter Other by year"]');
      await form.$('input[aria-label="From year"]').setValue("2025");
      await form.$('input[aria-label="Through year"]').setValue("2025");
      await form.$("button=Apply").click();
      await expect(filter).toHaveText("2025–2025");
      await expect(
        matrix.$('button[aria-label="Filter Browse by year"]'),
      ).toHaveText("All years");
      await expect(
        matrix.$('button[aria-label="Browse, d4, 1 game"]'),
      ).toHaveText("25%");
      await expect(
        matrix.$('button[aria-label="Other, d4, 1 game"]'),
      ).toHaveText("50%");
      await expect(
        matrix.$('button[aria-label="Other, e4, 0 games"]'),
      ).toBeDisabled();
      const rows = pane.$('table[aria-label="Matching games"]');
      await expect(rows.$$("tbody tr")).toBeElementsArrayOfSize(4);
      await expect(rows.$$("button=Browse")).toBeElementsArrayOfSize(4);
      await expect(rows.$$("button=Other")).toBeElementsArrayOfSize(2);
      await matrix.$('button[aria-label="Show games from Other"]').click();
      await expect(rows.$$("tbody tr")).toBeElementsArrayOfSize(2);
      await pane.$('button[aria-label="Single database"]').click();
      await expect(
        board.$('select[aria-label="Reference database"]'),
      ).toHaveValue(other);
      await expect(board.$("caption")).toHaveText(/2 games with a next move/);
      const back = board.$('button[aria-label="Back to comparison"]');
      await back.click();
      await expect(filter).toHaveText("2025–2025");
      const move = matrix.$('button[aria-label="Other, d4, 1 game"]');
      await move.click();
      await expect(rows.$$("tbody tr")).toBeElementsArrayOfSize(1);
      await matrix.$("button=Browse").click();
      await expect(
        board.$('select[aria-label="Reference database"]'),
      ).toHaveValue(browse);
      await expect(board.$("caption")).toHaveText(/4 games with a next move/);
      await back.click();
      await expect(move).toHaveAttribute("aria-pressed", "true");
      await matrix.$("button=Other").click();
      const single = board.$('section[aria-label="Databases"]');
      await expect(single.$("button=Games")).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await expect(single.$("span=Cora - Ada")).toBeDisplayed();
      await expect(single.$$("tbody tr")).toBeElementsArrayOfSize(1);
      await single.$("button=Moves").click();
      await expect(single.$("caption")).toHaveText(/2 games with a next move/);
      await back.click();
      await expect(move).toHaveAttribute("aria-pressed", "true");
      await expect(filter).toHaveText("2025–2025");
      await expect(
        matrix.$('button[aria-label="Filter Browse by year"]'),
      ).toHaveText("All years");
      await expect(rows.$$("tbody tr")).toBeElementsArrayOfSize(1);
      await expect(rows.$("tbody td:nth-child(3)")).toHaveText("d4");
      await pane.$('button[aria-label="Clear move filter"]').click();
      await expect(rows.$$("tbody tr")).toBeElementsArrayOfSize(4);
      await filter.click();
      await form.$("button=All years").click();
      await expect(filter).toHaveText("All years");
      await expect(rows.$$("button=Other")).toBeElementsArrayOfSize(4);
    });
  });

  it("keeps the active source and matching position when returning from comparison", async () => {
    await onPair(async (app, _browse, other) => {
      await app.$("header").$("aria/New board").click();
      await app.$('main:not([hidden]) button[aria-label="Compare"]').click();
      const board = app.$("main:not([hidden])");
      await board.$('button[aria-label="Choose comparison sources"]').click();
      await board
        .$('fieldset[aria-label="Choose comparison sources"] label input')
        .click();
      await app.keys("Escape");
      await board.$('button[aria-label="Single database"]').click();
      await expect(
        board.$('select[aria-label="Reference database"]'),
      ).toHaveValue(other);
      await expect(board.$('button[aria-label="Compare"]')).toBeDisplayed();
      await board.$('button[aria-label="Play e4"]').click();
      await board.$('button[aria-label="Games after e5"]').click();
      const players = board.$('button[aria-label="Select Ada – Ben"]');
      await nativeClick(app, players, "right");
      await app.$("button=Preview game").click();
      await expectText(
        () =>
          board.$(
            'aside[aria-label="Game preview"] button[aria-current="step"]',
          ),
        "1. e4",
      );
      await expectText(() => board.$('ol button[aria-current="true"]'), "e4");
      const boards = () => app.$$("header [data-board-tab]");
      await expect(boards()).toBeElementsArrayOfSize(1);
      await nativeClick(
        app,
        app.$('main:not([hidden]) button[aria-label="Select Ada – Ben"]'),
        "double",
      );
      // The next check keeps the tab it finds first, so the new tab must exist before it starts.
      await expect(boards()).toBeElementsArrayOfSize(2);
      await expectText(
        () => app.$('header [data-board-tab][aria-selected="true"]'),
        "Ada - Ben",
      );
      await expectText(
        () => app.$('main:not([hidden]) ol button[aria-current="true"]'),
        "e4",
      );
    });
  });

  it("keeps a different reference in each tile and opens the original numbered game after filtering", async () => {
    await onCollection(async (app) => {
      const source = join(directory, "League.pgn");
      const league = join(directory, "League.zobrist");
      writeFileSync(
        source,
        [
          '[White "A"]\n\n1. e4 e5 1-0',
          '[White "B"]\n\n1. d4 d5 0-1',
          '[White "C"]\n\n1. e4 c5 1/2-1/2',
        ].join("\n\n"),
      );
      await importPgn(app, source, league);
      await app.$("header").$("aria/New board").click();
      await choose("View", "Add database", app);
      await choose("View", "Add database", app);
      const first = tile("Database", app);
      const second = tile("Database 2", app);
      await expect(second.$("aria/Games after c4")).toBeDisplayed();
      await app.execute(
        `const select = arguments[0];
         select.value = arguments[1];
         select.dispatchEvent(new Event("change", { bubbles: true }));`,
        await second.$("select").getElement(),
        league,
      );
      const played = 'table[aria-label="Moves played"] tbody';
      await expect(second.$$(`${played} tr`)).toBeElementsArrayOfSize(2);
      await expect(second.$("caption")).toHaveText(/3 games with a next move/);
      await expect(second.$("tbody tr td:nth-child(2)")).toHaveAttribute(
        "title",
        "66.7% of games with a next move",
      );
      await expect(second.$('th[aria-label="White score"]')).toBeDisplayed();
      expect(
        await second.$$(`${played} td`).map((cell) => cell.getText()),
      ).toEqual(["e4", "2", "75%", "50%", "d4", "1", "0%", "0%"]);
      await expect(first.$("select")).toHaveValue(browse);
      await expect(first.$("aria/Games after c4")).toBeDisplayed();
      await first.$("aria/Games after Nf3").click();
      await expect(first.$("span=Ben - Cora")).toBeDisplayed();
      await expect(first.$("span=Ada - Ben")).not.toExist();
      await first.$("button=All games").click();
      await expect(first.$("span=Ada - Ben")).toBeDisplayed();
      await first.$("button=Moves").click();
      await first.$("aria/Games after Nf3").click();
      await expect(first.$("span=Ben - Cora")).toBeDisplayed();
      await expect(first.$("span=Ada - Ben")).not.toExist();
      const boards = () => app.$$('header [role="tab"][data-board-tab]');
      await expect(boards()).toBeElementsArrayOfSize(1);
      await nativeClick(app, first.$("span=Ben - Cora"), "double");
      await expect(boards()).toBeElementsArrayOfSize(2);
      await expectText(
        () =>
          app.$('header [role="tab"][data-board-tab][aria-selected="true"]'),
        "Ben - Cora",
      );
      await expect(tile("Database", app).$("select")).toHaveValue(browse);
      await expect(tile("Database 2", app).$("select")).toHaveValue(league);
      await app
        .$('header [role="tab"][data-board-tab][aria-selected="false"]')
        .click();
      await expect(tile("Database", app).$("select")).toHaveValue(browse);
      await expect(tile("Database 2", app).$("select")).toHaveValue(league);
      await expect(
        tile("Database 2", app).$$(`${played} tr`),
      ).toBeElementsArrayOfSize(2);
    });
  });

  it("retains a selected reference when adding the engine and a second database", async () => {
    await onPair(async (app, browse, other) => {
      await app.$("header").$("aria/New board").click();
      await choose("View", "Add database", app);
      const select = tile("Database", app).$(
        'select[aria-label="Reference database"]',
      );
      await expect(select).toHaveValue(browse);
      await app.execute(
        `const select = arguments[0];
         select.value = arguments[1];
         select.dispatchEvent(new Event("change", { bubbles: true }));`,
        await select.getElement(),
        other,
      );
      await expect(select).toHaveValue(other);
      await app
        .$('main:not([hidden]) [aria-label="Start engine analysis"]')
        .click();
      await expect(tile("Engine", app)).toBeDisplayed();
      await expect(tile("Database", app).$("select")).toHaveValue(other);
      await choose("View", "Add database", app);
      await expect(tile("Database 2", app).$("select")).toHaveValue(browse);
      await expect(tile("Database", app).$("select")).toHaveValue(other);
    });
  });
});
