import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { expect } from "@wdio/globals";
import { chooseBoardTool, expectMove, play } from "./board";
import { visitPage } from "./desktop-session";
import { expectText } from "./expect-text";
import { answerNextPicker, importPgn, pick } from "./file-picker";
import {
  allCollections,
  documentTab,
  expectFilePickerReady,
  expectSelectedCollection,
  filesToolbar,
} from "./library";
import { nativeKey } from "./native-key";
import { nativeClick, nativePointer } from "./native-pointer";
import { choose, inWindow, tile, tiles } from "./tiles";

const root = fileURLToPath(new URL("../../../../", import.meta.url));
const fixture = join(root, "crates/cli/tests/fixtures/browse.pgn");
const table = 'main:not([hidden]) table[aria-label="Collection games"]';

function field(app: WebdriverIO.Browser, label: string) {
  return app.$(
    `//main[not(@hidden)]//label[normalize-space(text())="${label}"]/*[self::input or self::select]`,
  );
}

async function chooseResult(app: WebdriverIO.Browser, result: string) {
  // The native select menu is outside the web view.
  await app.execute(
    `const select = arguments[0];
     select.value = arguments[1];
     select.dispatchEvent(new Event("change", { bubbles: true }));`,
    await field(app, "Result").getElement(),
    result,
  );
}

async function expectNumbers(app: WebdriverIO.Browser, numbers: number[]) {
  await app.waitUntil(
    async () => {
      const actual = await app.execute<number[], [string]>(
        `return Array.from(document.querySelectorAll(arguments[0]), cell => Number(cell.textContent))`,
        `${table} tbody tr td:first-child`,
      );
      return isDeepStrictEqual(actual, numbers);
    },
    { timeoutMsg: `Expected game numbers ${numbers.join(", ")}` },
  );
}

describe("games in a collection", () => {
  let directory: string;
  let browse: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "zobrist-games-"));
    browse = join(directory, "Browse.zobrist");
  });
  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  function onCollection(check: (app: WebdriverIO.Browser) => Promise<void>) {
    return visitPage(directory, "Files", async (app) => {
      await expectFilePickerReady(app);
      await importPgn(app, fixture, browse);
      await expectSelectedCollection(app, browse);
      await app.$("main:not([hidden])").$("button=Browse.zobrist").click();
      await expectNumbers(app, [1, 2, 3, 4]);
      await check(app);
    });
  }

  it("highlights the whole collection row without opening it", async () => {
    await onCollection(async (app) => {
      await allCollections(app);
      const row = app.$('section[aria-label="General"] li');
      await expect(row.$$("button")).toBeElementsArrayOfSize(3);
      for (const button of await row.$$("button")) {
        const point = await app.execute(
          `const { x, y, width, height } = arguments[0].getBoundingClientRect();
           return [screenX + Math.floor(x + width / 2), screenY + Math.floor(y + height / 2)].join(" ");`,
          button,
        );
        nativePointer("move", ...String(point).split(" "));
        await app.waitUntil(() =>
          app.execute<boolean, [WebdriverIO.Element]>(
            'return arguments[0].matches(":hover")',
            button,
          ),
        );
        expect((await row.getCSSProperty("background-color")).parsed.hex).toBe(
          "#203e38",
        );
        expect(
          await app.execute(
            "return getComputedStyle(arguments[0]).backgroundColor",
            button,
          ),
        ).toBe("rgba(0, 0, 0, 0)");
      }
      await expect(documentTab(app, browse)).toHaveAttribute(
        "aria-selected",
        "false",
      );
      await expect(row.$("aria/Favorite Browse.zobrist")).toHaveAttribute(
        "aria-pressed",
        "false",
      );
      await expect(row.$("aria/Manage Browse.zobrist")).toHaveAttribute(
        "aria-expanded",
        "false",
      );
    });
  });

  it("keeps search next to the file filter at both widths", async () => {
    await onCollection(async (app) => {
      await allCollections(app);
      const toolbar = filesToolbar(app);
      for (const width of [1280, 420]) {
        await app.setWindowSize(width, 720);
        const search = toolbar.$('button[aria-label="Search files"]');
        const filter = toolbar.$("button*=All files");
        await expect(toolbar.$("aria/Open library folder")).toBeDisplayed();
        expect(
          (await filter.getLocation("x")) -
            (await search.getLocation("x")) -
            (await search.getSize("width")),
        ).toBe(2);
        await search.click();
        await toolbar.$("input").setValue("Browse");
        await expect(filter).toBeDisplayed();
        await filter.click();
        await toolbar.$('button[aria-label="Favorites"]').click();
        await expect(
          app.$("main:not([hidden])").$("p=No matching files."),
        ).toBeDisplayed();
        await toolbar.$("button*=Favorites").click();
        await toolbar.$('button[aria-label="All files"]').click();
        await expect(app.$('section[aria-label="General"] li')).toBeDisplayed();
        await search.click();
      }
    });
  });

  it("reveals the chosen collection from either menu without opening it", async () => {
    const profile = join(
      directory,
      "data",
      "io.github.echo8134.zobrist.nightly",
    );
    mkdirSync(profile, { recursive: true });
    const first = join(directory, "First & second");
    const second = join(directory, "Other, folder");
    function create(folder: string) {
      mkdirSync(folder);
      const path = join(folder, "Club.zobrist");
      writeFileSync(
        path,
        readFileSync(join(root, "crates/store/tests/fixtures/clean.zobrist")),
      );
      return path;
    }
    const paths = [create(first), create(second)] as const;
    writeFileSync(join(profile, "databases.json"), JSON.stringify(paths));
    const { PATH } = process.env;
    const opener = join(directory, "xdg-open");
    const log = join(directory, "locations");
    writeFileSync(log, "");
    writeFileSync(opener, '#!/bin/sh\nprintf "%s\\n" "$@" >> "$LOCATIONS"\n', {
      mode: 0o700,
    });
    await visitPage(
      directory,
      "Files",
      async (app) => {
        const firstRow = app.$('section[aria-label="General"] li:first-child');
        const secondRow = app.$(
          'section[aria-label="General"] li:nth-child(2)',
        );
        await expect(
          app.$$('section[aria-label="General"] li'),
        ).toBeElementsArrayOfSize(2);
        for (const [row, path] of [
          [firstRow, paths[0]],
          [secondRow, paths[1]],
        ] as const) {
          for (const action of ["Favorite", "Manage"])
            await expect(row.$(`aria/${action} Club.zobrist`)).toHaveAttribute(
              "aria-description",
              path,
            );
        }
        const reveal = () =>
          app
            .$('[role="menu"][aria-label="Manage collection"]')
            .$("button=Show in file manager");
        const locations = () => readFileSync(log, "utf8");
        await expect(firstRow.$("small")).toHaveText(paths[0]);
        await expect(secondRow.$("small")).toHaveText(paths[1]);
        await nativeClick(app, secondRow.$("aria/Club.zobrist"), "right");
        await nativeClick(app, reveal());
        await app.waitUntil(() => locations() === `${second}\n`);
        await firstRow.$("aria/Manage Club.zobrist").click();
        await nativeClick(app, reveal());
        await app.waitUntil(() => locations() === `${second}\n${first}\n`);
        await expect(firstRow.$("aria/Manage Club.zobrist")).toBeFocused();
        renameSync(paths[0], browse);
        await firstRow.$("aria/Manage Club.zobrist").click();
        await nativeClick(app, reveal());
        await expect(app.$('main:not([hidden]) span[role="alert"]')).toHaveText(
          "File unavailable. Check whether it was moved or deleted.",
        );
        expect(locations()).toBe(`${second}\n${first}\n`);
        await expect(app.$$('header [role="tab"]')).toBeElementsArrayOfSize(1);
      },
      { PATH: `${directory}:${PATH}`, LOCATIONS: log },
    );
  });

  it("lists the assigned repertoire and lights up only the matching destination while dragging", async () => {
    await onCollection(async (app) => {
      await allCollections(app);
      await app.$("aria/Manage Browse.zobrist").click();
      await app.$('[role="menu"]').$("aria/Use as").click();
      await app
        .$('[role="menu"][aria-label="Use as"]')
        .$("aria/White repertoire")
        .click();
      await expect(
        app.$('section[aria-label="White repertoire"]'),
      ).toBeDisplayed();
      await app.$("nav").$("aria/Opening repertoire").click();
      const page = app.$('main[data-section="Opening repertoire"]');
      await page
        .$('section[aria-label="White repertoire"]')
        .$("aria/Browse.zobrist")
        .click();
      await expectSelectedCollection(app, browse);
      await app.$("header").$("aria/New board").click();
      const toggle = app.$('button[aria-label="Repertoire hints"]');
      await expect(toggle).toHaveAttribute("aria-pressed", "false");
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-pressed", "true");
      const hint = () => app.$("[data-repertoire-hint]");
      await expect(hint()).not.toExist();
      const points = await app.execute(`
        const board = document.querySelector("main[data-game] cg-board").getBoundingClientRect();
        return [2, 3, 4].map(rank => [
          screenX + Math.floor(board.x + 4.5 * board.width / 8),
          screenY + Math.floor(board.y + (8.5 - rank) * board.height / 8)
        ].join(" ")).join(",");
      `);
      const [start, other, target] = String(points)
        .split(",")
        .map((point) => point.split(" "));
      if (!start || !other || !target) throw new Error("Missing board squares");
      nativePointer("move", ...start, "press", "1");
      try {
        nativePointer("move", ...target);
        await expect(hint()).toBeDisplayed();
        await expect(hint()).toHaveAttribute("data-repertoire-hint", "e4");
        nativePointer("move", ...other);
        await expect(hint()).not.toExist();
        nativePointer("move", ...target);
        await expect(hint()).toBeDisplayed();
        await expect(hint()).toHaveAttribute("data-repertoire-hint", "e4");
      } finally {
        nativePointer("release", "1");
      }
      await expectMove(app, "e4");
      await expect(hint()).not.toExist();
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-pressed", "false");
    });
  });

  it("finds a collection by its role and restores its saved filters and sort after quitting", async () => {
    await onCollection(async (app) => {
      await allCollections(app);
      const general = app.$('section[aria-label="General"]');
      const entry = general.$("aria/Browse.zobrist");
      expect(await entry.getAttribute("title")).toBeNull();
      await expect(entry).toHaveAttribute("aria-description", browse);
      await general.$("aria/Manage Browse.zobrist").click();
      await app
        .$('[role="menu"][aria-label="Manage collection"]')
        .$("aria/Use as")
        .click();
      const roles = app.$('[role="menu"][aria-label="Use as"]');
      await expect(roles.$("aria/General")).toHaveAttribute(
        "aria-checked",
        "true",
      );
      const white = roles.$(
        '[role="menuitemcheckbox"][aria-label="White repertoire"]',
      );
      await expect(white).toHaveAttribute("aria-checked", "false");
      await white.click();
      const group = app.$('section[aria-label="White repertoire"]');
      await expect(group.$("h2 span")).toHaveText("1");
      await expect(general).not.toExist();
      await app
        .$('main:not([hidden]) button[aria-label="Search files"]')
        .click();
      const find = app.$('main:not([hidden]) input[aria-label="Search files"]');
      await find.setValue("Black repertoire");
      await expect(
        app.$("main:not([hidden])").$("p=No matching files."),
      ).toBeDisplayed();
      await expect(group).not.toExist();
      await find.setValue("white REPERTOIRE");
      await expect(group.$("aria/Browse.zobrist")).toBeEnabled();
      await group.$("aria/Browse.zobrist").click();
      await expectSelectedCollection(app, browse);
      await app.$("main:not([hidden])").$("button=More filters").click();
      await field(app, "White player").setValue("Ada");
      await expectNumbers(app, [1, 4]);
      const byBlack = app.$(table).$("aria/Black");
      await byBlack.click();
      await expect(app.$(table)).toHaveAttribute("aria-busy", "false");
      await expect(
        app.$(`${table} th[aria-sort="ascending"] button`),
      ).toHaveAttribute("aria-label", "Black");
      await byBlack.click();
      await expectNumbers(app, [4, 1]);
      await app.$("main:not([hidden])").$("button=Save search…").click();
      await field(app, "Search name").setValue("Ada as White");
      await app
        .$("main:not([hidden])")
        .$("button=Save filters and sort")
        .click();
      await expect(
        app.$("main:not([hidden])").$("button=Ada as White"),
      ).toBeDisplayed();
      await app.$("main:not([hidden])").$("button=Clear filters").click();
      await expect(field(app, "White player")).toHaveValue("");
    });
    await visitPage(directory, "Files", async (app) => {
      const group = app.$('section[aria-label="White repertoire"]');
      await expect(group.$("aria/Browse.zobrist")).toBeEnabled();
      await group.$("aria/Browse.zobrist").click();
      await expectNumbers(app, [1, 2, 3, 4]);
      await app.$("main:not([hidden])").$("button=Ada as White").click();
      await expect(field(app, "White player")).toHaveValue("Ada");
      await expect(field(app, "Black player")).toHaveValue("");
      await expect(app.$(table)).toHaveAttribute("aria-busy", "false");
      await expect(
        app.$(`${table} th[aria-sort="descending"] button`),
      ).toHaveAttribute("aria-label", "Black");
      await expectNumbers(app, [4, 1]);
      await app.$("aria/Remove saved search Ada as White").click();
      await expect(
        app.$("main:not([hidden])").$("button=Ada as White"),
      ).not.toExist();
      await expectNumbers(app, [4, 1]);
    });
  }).timeout(60_000);

  it("previews the main line without editing a board and opens the exact move in the filtered sequence", async () => {
    await onCollection(async (app) => {
      const original = readFileSync(browse);
      await app.$("header").$("aria/New board").click();
      await play(app, "e2", "e4", "e4");
      await documentTab(app, browse).click();
      await expectSelectedCollection(app, browse);
      await field(app, "Event").setValue("Harbor");
      await expectNumbers(app, [1, 2]);
      await app.$(table).$("aria/Preview game 2").click();
      const preview = app.$(
        'main:not([hidden]) aside[aria-label="Game preview"]',
      );
      await expect(app.$("dialog[open]")).not.toExist();
      await expect(app.$(table)).toBeDisplayed();
      await expect(preview.$("h2")).toHaveText("Cora – Ada");
      await expect(preview.$("cg-board")).toBeDisplayed();
      const line = preview.$('nav[aria-label="Main line"]');
      const current = () => line.$('button[aria-current="step"]');
      await expectText(() => current(), "Start");
      expect(await line.$$("button").map((move) => move.getText())).toEqual([
        "Start",
        "1. d4",
        "1... d5",
        "2. c4",
      ]);
      await current().click();
      await app.keys("End");
      await expectText(() => current(), "2. c4");
      await app.keys("ArrowLeft");
      await expectText(() => current(), "1... d5");
      await expect(
        app.$$('header [role="tab"][data-board-tab]'),
      ).toBeElementsArrayOfSize(1);
      await preview.$("button=Open here").click();
      await expect(preview).not.toExist();
      await expect(
        app.$$('header [role="tab"][data-board-tab]'),
      ).toBeElementsArrayOfSize(2);
      await expectText(
        () =>
          app.$('header [role="tab"][data-board-tab][aria-selected="true"]'),
        "Cora - Ada",
      );
      const active = () =>
        tile("Notation", app).$('ol button[aria-current="true"]');
      await expectText(() => active(), "d5");
      await expect(app.$("aria/Previous game")).toBeEnabled();
      await expect(app.$("aria/Next game")).toBeDisabled();
      await app
        .$('header [role="tab"][data-board-tab][aria-selected="false"]')
        .click();
      await expectText(() => active(), "e4");
      expect(readFileSync(browse)).toEqual(original);
    });
  });

  it("browses and selects rows without opening a board or moving the preview to the front", async () => {
    await onCollection(async (app) => {
      const title = app.$(
        'main:not([hidden]) aside[aria-label="Game preview"] h2',
      );
      const rows = () => app.$$(`${table} tbody tr[aria-selected="true"]`);
      const eventCell = app.$(`${table} tbody tr td:last-child`);
      const origin = await eventCell.getLocation();
      await eventCell.click();
      await expect(title).toHaveText("Ada – Ben");
      expect(await eventCell.getLocation()).toEqual(origin);
      await app.keys("ArrowDown");
      await expect(title).toHaveText("Cora – Ada");
      await expect(rows()).toBeElementsArrayOfSize(1);
      await app.execute(
        `document.querySelector(arguments[0]).dispatchEvent(new MouseEvent("click", {bubbles:true, shiftKey:true}))`,
        `${table} tbody tr:nth-child(4)`,
      );
      await expect(rows()).toBeElementsArrayOfSize(3);
      await app.execute(
        `document.querySelector(arguments[0]).dispatchEvent(new MouseEvent("click", {bubbles:true, ctrlKey:true}))`,
        `${table} tbody tr:nth-child(3)`,
      );
      await expect(rows()).toBeElementsArrayOfSize(2);
      await expect(app.$("button=Copy rows")).toBeEnabled();
      await expect(app.$("dialog[open]")).not.toExist();
      await expect(app.$("header [data-board-tab]")).not.toExist();
      await app.$("aria/Close preview").click();
      await expect(title).not.toExist();
      await expect(rows()).toBeElementsArrayOfSize(2);
      await app.$("button=Show preview").click();
      await expect(title).toExist();
      const end = () => app.$("aria/Last preview position (End)");
      await expect(end()).toBeEnabled();
      // Only a real click moves the focus into the preview, where the arrow keys are read.
      await nativeClick(app, end());
      // Real input arrives after the call returns. The button is disabled once the last position shows.
      await expect(end()).toBeDisabled();
      const line =
        'main:not([hidden]) aside[aria-label="Game preview"] nav[aria-label="Main line"]';
      // A kept element stays the same move button, so every check looks the current step up again.
      const step = () => app.$(`${line} button[aria-current="step"]`);
      const labels = await app
        .$$(`${line} button`)
        .map((move) => move.getText());
      const [previous, last] = labels.slice(-2);
      if (!previous || !last) throw new Error("Missing preview moves");
      await expectText(() => step(), last);
      await app.keys("ArrowLeft");
      await expectText(() => step(), previous);
      expect(await step().getText()).not.toBe(last);
    });
  });

  it("copies, exports and trains with only the selected games in the order of the list", async () => {
    const second = `[Event "Harbor Open"]
[Date "2025.03.02"]
[White "Cora"]
[Black "Ada"]
[Result "0-1"]
[Annotator "Dan"]

1. d4 d5 {Main reply.} (1... Nf6 $1 {Knight out.}) 2. c4 0-1
`;
    const third = `[White "Ben"]
[Black "Cora"]
[Result "1/2-1/2"]

1. Nf3 Nf6 1/2-1/2
`;
    const fifth = `[White "Eve"]
[Black "Finn"]
[Result "*"]

1. f4 *
`;
    const source = join(directory, "Five.pgn");
    writeFileSync(
      source,
      [
        '[White "Ada"]\n[Black "Ben"]\n[Result "1-0"]\n\n1. e4 e5 1-0\n',
        second,
        third,
        '[White "Ada"]\n[Black "Dan"]\n[Result "*"]\n\n1. c4 *\n',
        fifth,
      ].join("\n"),
    );
    const exported = join(directory, "Two.pgn");
    const drill = join(directory, "Drill.zobrist");

    async function expectAnnotatedGame(app: WebdriverIO.Browser) {
      const notation = tile("Notation", app);
      await expect(notation.$("span=Main reply.")).toBeDisplayed();
      await expect(notation.$("ol ol button")).toHaveText(/^Nf6/);
      await expect(notation.$("span=Knight out.")).toBeDisplayed();
    }

    await visitPage(directory, "Files", async (app) => {
      await expectFilePickerReady(app);
      await importPgn(app, source, browse);
      await expectSelectedCollection(app, browse);
      const original = readFileSync(browse);
      await app.$(table).$("aria/Number").click();
      await expectNumbers(app, [5, 4, 3, 2, 1]);

      const game = (number: number) =>
        app.$(table).$(`aria/Preview game ${number}`);
      async function click(
        number: number,
        keys: { ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean } = {},
      ) {
        await app.execute(
          `arguments[0].dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...arguments[1] }));`,
          await game(number).getElement(),
          keys,
        );
      }
      async function expectSelected(numbers: number[]) {
        await app.waitUntil(
          async () => {
            const actual = await app.execute<number[], [string]>(
              `return Array.from(document.querySelectorAll(arguments[0]), cell => Number(cell.textContent))`,
              `${table} tbody tr[aria-selected="true"] td:first-child`,
            );
            return isDeepStrictEqual(actual, numbers);
          },
          { timeoutMsg: `Expected the selection ${numbers.join(", ")}` },
        );
      }
      const menu = () => app.$('[role="menu"][aria-label="Game actions"]');
      async function openMenu(number: number, action: string) {
        await nativeClick(app, game(number), "right");
        await expect(menu()).toBeFocused();
        const entry = menu().$(`button=${action}`);
        await expect(entry).toBeEnabled();
        return entry;
      }
      // Only real input may write to the clipboard.
      async function act(
        number: number,
        action: string,
        confirmation?: string,
      ) {
        const entry = await openMenu(number, action);
        await app.execute("arguments[0].focus()", entry);
        await expect(entry).toBeFocused();
        nativeKey("enter");
        await expect(menu()).not.toExist();
        if (confirmation) {
          const status = app.$('main:not([hidden]) span[role="status"]');
          await expect(status).toHaveText(confirmation);
          await expect(status).toBeDisplayed();
        }
      }
      async function expectClipboard(text: string) {
        await app.$("header").$("aria/New board").click();
        await chooseBoardTool("Edit", "Paste PGN…", app);
        const main = app.$("main:not([hidden])");
        const field = main.$("aria/PGN text");
        await field.click();
        await expect(field).toBeFocused();
        nativeKey("paste");
        await app.waitUntil(async () => (await field.getValue()) === text, {
          timeoutMsg: `Expected the clipboard to hold ${text}`,
        });
        await main.$("button=Cancel").click();
        await documentTab(app, browse).click();
        await expectSelectedCollection(app, browse);
      }

      await click(4);
      await click(2, { shiftKey: true });
      await expectSelected([4, 3, 2]);
      await click(2);
      await click(5, { metaKey: true });
      await expectSelected([5, 2]);
      await click(5, { ctrlKey: true });
      await expectSelected([2]);
      await click(5, { ctrlKey: true });
      await expectSelected([5, 2]);

      await openMenu(2, "Copy selected games");
      await expectSelected([5, 2]);
      nativeKey("escape");
      await expect(menu()).not.toExist();

      await act(3, "Copy game", "Copied 1 game");
      await expectSelected([5, 2]);
      await expectClipboard(third);
      await act(2, "Copy selected games", "Copied 2 games");
      await expectClipboard(`${fifth}\n${second}`);
      await act(2, "Copy selected rows", "Copied 2 rows");
      await expectClipboard(
        "5\tEve\tFinn\t*\t?\t?\n2\tCora\tAda\t0-1\t2025.03.02\tHarbor Open",
      );
      await expectSelected([5, 2]);

      const files = () => readdirSync(directory).sort();
      const before = files();
      const alert = () => app.$('main:not([hidden]) p[role="alert"]');
      for (const [picker, action, destination] of [
        ["PickPgnPath", "Export selected games…", exported],
        ["PickNewDatabasePath", "Train with selected games…", drill],
      ] as const) {
        await answerNextPicker(picker, null, app);
        await act(2, action);
        await app.waitUntil(() =>
          app.execute<boolean, []>("return Boolean(window.pickerRequest)"),
        );
        await expectSelected([5, 2]);
        await expect(alert()).not.toExist();
        expect(existsSync(destination)).toBe(false);
      }
      expect(files()).toEqual(before);

      for (const [picker, action, destination] of [
        ["PickPgnPath", "Export selected games…", exported],
        ["PickNewDatabasePath", "Train with selected games…", drill],
      ] as const) {
        writeFileSync(destination, "mine");
        await answerNextPicker(picker, destination, app);
        await act(2, action);
        await expect(alert()).toHaveText(
          `A file already exists at ${destination}. Choose a new file.`,
        );
        expect(readFileSync(destination, "utf8")).toBe("mine");
        rmSync(destination);
        await answerNextPicker(picker, destination, app);
        await act(2, action);
        await app.waitUntil(() => existsSync(destination));
        await expect(alert()).not.toExist();
      }
      expect(readFileSync(exported, "utf8")).toBe(`${fifth}\n${second}`);
      expect(files()).toEqual([...before, "Drill.zobrist", "Two.pgn"].sort());
      expect(readFileSync(browse)).toEqual(original);

      await pick("File", exported, app);
      await expect(documentTab(app, exported)).toHaveAttribute(
        "aria-selected",
        "true",
      );
      const pgn = app.$('main:not([hidden]) table[aria-label="PGN games"]');
      await expect(pgn.$$("tbody tr")).toBeElementsArrayOfSize(2);
      await expect(pgn.$("tbody tr:first-child")).toHaveText(/Eve/);
      await expect(pgn.$("tbody tr:last-child")).toHaveText(/Cora/);
      await pgn.$("aria/Open game 2").click();
      await expectAnnotatedGame(app);

      await allCollections(app);
      await expect(
        app.$('section[aria-label="Training"]').$("aria/Drill.zobrist"),
      ).toBeEnabled();
    });

    await visitPage(directory, "Files", async (app) => {
      await allCollections(app);
      await app
        .$('section[aria-label="Training"]')
        .$("aria/Drill.zobrist")
        .click();
      await expectSelectedCollection(app, drill);
      await expectNumbers(app, [1, 2]);
      const white = app.$$(`${table} tbody td:nth-child(2)`);
      expect(await white.map((cell) => cell.getText())).toEqual([
        "Eve",
        "Cora",
      ]);
      await nativeClick(app, app.$(table).$("aria/Preview game 2"), "double");
      await expectAnnotatedGame(app);
      await allCollections(app);
      await app
        .$('section[aria-label="General"]')
        .$("aria/Browse.zobrist")
        .click();
      await expectSelectedCollection(app, browse);
      await expectNumbers(app, [1, 2, 3, 4, 5]);
    });
  }).timeout(90_000);

  it("opens separate games in the background without losing the filtered list", async () => {
    await onCollection(async (app) => {
      await field(app, "Event").setValue("Harbor");
      await expectNumbers(app, [1, 2]);
      const boards = () => app.$$("header [data-board-tab]");
      await nativeClick(app, app.$(table).$("aria/Preview game 1"), "middle");
      await expect(boards()).toBeElementsArrayOfSize(1);
      await expectSelectedCollection(app, browse);
      await nativeClick(app, app.$(table).$("aria/Preview game 2"), "right");
      const menu = app.$('[role="menu"][aria-label="Game actions"]');
      await expect(menu.$("button=Open in new tab")).toBeEnabled();
      await menu.$("button=Open in background tab").click();
      await expect(boards()).toBeElementsArrayOfSize(2);
      await expectSelectedCollection(app, browse);
      await expectNumbers(app, [1, 2]);
      expect(await boards().map((tab) => tab.getText())).toEqual([
        "Ada - Ben",
        "Cora - Ada",
      ]);
      await app.$("header").$("aria/Cora - Ada").click();
      await expect(app.$("main[data-game] cg-board")).toBeDisplayed();
      await documentTab(app, browse).click();
      await expect(field(app, "Event")).toHaveValue("Harbor");
      await expectNumbers(app, [1, 2]);
    });
  });

  it("follows a variation while the database is open and stops at close, even during the fade", async () => {
    const source = join(directory, "Lines.pgn");
    writeFileSync(
      source,
      `[Event "Line A"]
[White "Alice"]
[Black "Alex"]
[Result "*"]

1. Nf3 Nf6 2. g3 g6 3. Bg2 *

[Event "Line B"]
[White "Betty"]
[Black "Ben"]
[Result "*"]

1. g3 Nf6 2. Nf3 g6 3. d4 *

[Event "Variation only"]
[White "Cara"]
[Black "Carl"]
[Result "*"]

1. e4 (1. Nf3 Nf6 2. g3 g6 3. c4) e5 *
`,
    );
    await visitPage(directory, "Files", async (app) => {
      await expectFilePickerReady(app);
      await importPgn(app, source, browse);
      await expectSelectedCollection(app, browse);
      await app.$("header").$("aria/New board").click();
      await app.execute(`
        const original = window.fetch;
        const endpoint = window.__TAURI_INTERNALS__.convertFileSrc("answer", "ipc");
        window.lookups = 0;
        window.fetch = async function(input, options) {
          const response = original.call(window, input, options);
          if (String(input) === endpoint && typeof options?.body === "string" &&
              JSON.parse(options.body).request?.type === "SearchDatabasePosition") {
            window.lookups++;
            if (window.hold) {
              window.hold = false;
              await new Promise(resolve => { window.release = resolve; });
            }
          }
          return response;
        };
      `);
      const count = () => app.execute("return window.lookups");
      await play(app, "e2", "e4", "e4");
      await app.keys("ArrowLeft");
      await expect(
        app.$('main:not([hidden]) ol [aria-current="true"]'),
      ).not.toExist();
      await play(app, "g1", "f3", "Nf3");
      await play(app, "g8", "f6", "Nf6");
      await play(app, "g2", "g3", "g3");
      await play(app, "g7", "g6", "g6");
      await expectText(
        () => app.$('main:not([hidden]) ol ol button[aria-current="true"]'),
        "g6",
      );
      expect(await count()).toBe(0);

      await choose("View", "Add database", app);
      const pane = () => tile("Database", app);
      await expect(pane().$("caption")).toHaveText(/2 games with a next move/);
      await expect(pane().$("aria/Games after Bg2")).toHaveText("1");
      await expect(pane().$("aria/Games after d4")).toHaveText("1");
      await expect(
        pane().$$('table[aria-label="Moves played"] tbody tr'),
      ).toBeElementsArrayOfSize(2);
      const previewed = () => pane().$('table[aria-label="Matching games"]');
      await expect(previewed().$$("tbody tr")).toBeElementsArrayOfSize(2);
      const handlesArrows = await app.execute(
        `const select = arguments[0];
         select.focus();
         return select.dispatchEvent(new KeyboardEvent("keydown", {
           key: "ArrowLeft", cancelable: true, bubbles: true
         }));`,
        await pane().$("select").getElement(),
      );
      expect(handlesArrows).toBe(true);
      await play(app, "c2", "c4", "c4");
      await expect(pane().$("p")).toHaveText("No games match this position.");
      await expect(pane().$("tbody")).not.toExist();
      await app.keys("ArrowLeft");
      await expect(pane().$("aria/Games after d4")).toHaveText("1");
      // Pause any exit animation so a slow runner cannot miss searches during the fade.
      await app.execute(`
        window.hold = true;
        const style = document.createElement("style");
        style.textContent = "section[inert] { animation-play-state: paused !important }";
        document.head.append(style);
      `);
      await app.keys("ArrowLeft");
      await expectMove(app, "g3");
      await app.waitUntil(() => app.execute("return !!window.release"));
      await expect(previewed()).not.toExist();
      const before = await count();
      await pane().moveTo();
      await pane().$("aria/Close Database").click();
      await expect(pane()).not.toExist();
      await app.execute("window.release()");
      await app.keys("ArrowRight");
      await expectMove(app, "g6");
      await app.keys("ArrowLeft");
      await expectMove(app, "g3");
      await app.execute(
        'for (const animation of document.querySelector("section[inert]")?.getAnimations() ?? []) animation.finish()',
      );
      await expect(app.$("main:not([hidden]) section[inert]")).not.toExist();
      await app.keys("ArrowRight");
      await expectMove(app, "g6");
      await app.keys("ArrowLeft");
      await expectMove(app, "g3");
      expect(await count()).toBe(before);
      await choose("View", "Add database", app);
      await expect(pane().$("aria/Games after g6")).toHaveText("2");

      await app.keys("ArrowRight");
      await pane().$("aria/Games after d4").click();
      await expect(pane()).toHaveText(/d4 · 1 game/);
      await expect(pane().$$("tbody tr")).toBeElementsArrayOfSize(1);
      const match = pane().$('button[aria-label="Select Betty – Ben"]');
      await expect(match).toBeDisplayed();
      await expectMove(app, "g6");

      const boards = () => app.$$("header [data-board-tab]");
      await expect(boards()).toBeElementsArrayOfSize(1);
      await nativeClick(app, match, "double");
      await expect(boards()).toBeElementsArrayOfSize(2);
      await expectText(
        () => app.$('header [data-board-tab][aria-selected="true"]'),
        "Betty - Ben",
      );
      const current = () =>
        app.$('main:not([hidden]) ol button[aria-current="true"]');
      await expectText(() => current(), "g6");
      await app.keys("ArrowRight");
      await expectText(() => current(), "d4");
    });
  });

  it("inserts the previewed moves of a transposed game as one line and leaves the collection as it was", async () => {
    const source = join(directory, "Lines.pgn");
    const study = join(directory, "Study.pgn");
    writeFileSync(
      source,
      `[Event "Line A"]
[White "Alice"]
[Black "Alex"]
[Result "*"]

1. e4 e5 *

[Event "Line B"]
[White "Betty"]
[Black "Ben"]
[Result "*"]

1. g3 Nf6 2. Nf3 g6 3. d4 d5 4. Bg2 Bg7 *
`,
    );
    await visitPage(directory, "Files", async (app) => {
      await expectFilePickerReady(app);
      await importPgn(app, source, browse);
      await expectSelectedCollection(app, browse);
      const original = readFileSync(browse);
      await app.$("header").$("aria/New board").click();
      await play(app, "g1", "f3", "Nf3");
      await play(app, "g8", "f6", "Nf6");
      await play(app, "g2", "g3", "g3");
      await play(app, "g7", "g6", "g6");
      await play(app, "f1", "g2", "Bg2");
      await app.keys("ArrowLeft");
      await expectMove(app, "g6");
      await choose("View", "Add database", app);

      const pane = () => tile("Database", app);
      const preview = () => pane().$('aside[aria-label="Game preview"]');
      const step = () => preview().$('button[aria-current="step"]');
      const shown = (label: string) =>
        preview().$('nav[aria-label="Main line"]').$(`button=${label}`);
      const insert = () => preview().$("button=Insert");
      const notation = () => tile("Notation", app);
      const tool = (name: string) =>
        notation().$(`button[aria-label="${name}"]`);
      const current = () => notation().$('ol button[aria-current="true"]');
      const mainLine = "ol:not(ol ol) > li > span > button";
      const sideLine = "ol ol > li > span > button";
      const moves = (line: string) =>
        notation()
          .$$(line)
          .map((move) => move.getText());
      const boards = () => app.$$('header [role="tab"][data-board-tab]');
      async function previewTransposition() {
        // The tile keeps the Games tab after the board has walked.
        await pane().$('button[aria-label="Moves"]').click();
        await pane().$("aria/Games after d4").click();
        await expect(pane()).toHaveText(/d4 · 1 game/);
        await pane().$('button[aria-label="Preview Betty – Ben"]').click();
        await expectText(() => step(), "2... g6");
      }

      await previewTransposition();
      await expect(insert()).toBeDisabled();
      await shown("2. Nf3").click();
      await expectText(() => step(), "2. Nf3");
      await expect(insert()).toBeDisabled();
      await shown("4. Bg2").click();
      await expectText(() => step(), "4. Bg2");
      await expect(insert()).toBeEnabled();

      // Deliver the click only after the board has walked away from the searched position.
      await app.execute(`
        const original = window.fetch;
        const endpoint = window.__TAURI_INTERNALS__.convertFileSrc("answer", "ipc");
        window.fetch = function(input, options) {
          if (String(input) === endpoint && typeof options?.body === "string" &&
              JSON.parse(options.body).request?.type === "AddDatabaseVariation") {
            window.fetch = original;
            return new Promise((resolve, reject) => {
              window.releaseInsertion = async () => {
                try {
                  const response = await original.call(window, input, options);
                  const answer = await response.clone().json();
                  resolve(response);
                  return answer.answer.type;
                } catch (error) { reject(error); throw error; }
              };
            });
          }
          return original.call(window, input, options);
        };`);
      await insert().click();
      await app.waitUntil(async () =>
        Boolean(
          await app.execute("return window.releaseInsertion !== undefined"),
        ),
      );
      await notation().$("ol").$("button=g3").click();
      await expectText(() => current(), "g3");
      expect(await app.execute("return window.releaseInsertion()")).toBe(
        "Refused",
      );
      await expect(notation().$("ol ol")).not.toExist();
      await notation().$("ol").$("button=g6").click();
      await expectMove(app, "g6");
      await expectText(() => current(), "g6");

      await previewTransposition();
      await shown("4. Bg2").click();
      await expectText(() => step(), "4. Bg2");
      await insert().click();
      await expect(notation().$$(sideLine)).toBeElementsArrayOfSize(3);
      expect(await moves(sideLine)).toEqual(["d4", "d5", "Bg2"]);
      expect(await moves(mainLine)).toEqual(["Nf3", "Nf6", "g3", "g6", "Bg2"]);
      await expectText(() => current(), "g6");
      await insert().click();
      await expect(preview().$('[role="status"]')).toHaveText(
        "Already in notation.",
      );
      expect(await moves(sideLine)).toEqual(["d4", "d5", "Bg2"]);
      expect(readFileSync(browse)).toEqual(original);

      await expect(boards()).toBeElementsArrayOfSize(1);
      await preview().$("button=Open here").click();
      await expect(boards()).toBeElementsArrayOfSize(2);
      await expectText(
        () =>
          app.$('header [role="tab"][data-board-tab][aria-selected="true"]'),
        "Betty - Ben",
      );
      await expectText(() => current(), "Bg2");
      await app
        .$('header [role="tab"][data-board-tab][aria-selected="false"]')
        .click();
      await expectText(() => current(), "g6");

      await tool("Undo").click();
      await expect(notation().$("ol ol")).not.toExist();
      expect(await moves(mainLine)).toEqual(["Nf3", "Nf6", "g3", "g6", "Bg2"]);
      await expectText(() => current(), "g6");
      await tool("Redo").click();
      await expect(notation().$$(sideLine)).toBeElementsArrayOfSize(3);

      await tool("Save").click();
      const dialog = app.$("dialog:modal");
      await expect(dialog.$("h2")).toHaveText("Save game");
      await answerNextPicker("PickPgnPath", study, app);
      await dialog.$("button=New PGN…").click();
      await expect(dialog.$("aria/Save")).toBeEnabled();
      await dialog.$("aria/Save").click();
      await expect(dialog).not.toExist();
      expect(readFileSync(study, "utf8")).toContain(
        "1. Nf3 Nf6 2. g3 g6 3. Bg2 (3. d4 d5 4. Bg2) *",
      );

      await app
        .$(
          'header [role="tablist"] > :nth-child(1 of :has(> [data-board-tab])) > [aria-label^="Close "]',
        )
        .click();
      await expect(boards()).toBeElementsArrayOfSize(1);
      await pick("File", study, app);
      await expect(documentTab(app, study)).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await app.$("main:not([hidden]) table tbody tr").click();
      await expect(boards()).toBeElementsArrayOfSize(2);
      await expect(notation().$$(sideLine)).toBeElementsArrayOfSize(3);
      expect(await moves(sideLine)).toEqual(["d4", "d5", "Bg2"]);
      expect(await moves(mainLine)).toEqual(["Nf3", "Nf6", "g3", "g6", "Bg2"]);
      expect(readFileSync(browse)).toEqual(original);
    });
  }).timeout(60_000);

  it("follows the board and distinguishes final positions, no matches and unreadable collections", async () => {
    await onCollection(async (app) => {
      await app.$("header").$("aria/New board").click();
      await choose("View", "Add database", app);
      const pane = tile("Database", app).$('section[aria-label="Databases"]');
      await expect(pane.$("aria/Games after c4")).toBeDisplayed();
      await play(app, "e2", "e4", "e4");
      await expect(pane.$("aria/Games after e5")).toBeDisplayed();
      await expect(
        pane.$$('table[aria-label="Moves played"] tbody tr'),
      ).toBeElementsArrayOfSize(1);
      await play(app, "e7", "e5", "e5");
      await expect(pane.$("p")).toHaveText("All matching games end here.");
      await pane.$("button=Games").click();
      await expect(pane.$("span=Ada - Ben")).toBeDisplayed();
      await play(app, "g1", "f3", "Nf3");
      await expect(pane.$("p")).toHaveText("No games match this position.");
      const moved = join(directory, "Moved.zobrist");
      renameSync(browse, moved);
      await app.keys("ArrowLeft");
      await expect(pane.$('[role="alert"]')).toHaveText(/File unavailable/);
      renameSync(moved, browse);
      await pane.$("button=Retry").click();
      await expect(pane.$("span=Ada - Ben")).toBeDisplayed();
    });
  });

  it("opens a matching game from below the moves without another lookup", async () => {
    await onCollection(async (app) => {
      await app.$("header").$("aria/New board").click();
      await choose("View", "Add database", app);
      const pane = () => tile("Database", app);
      const games = () => pane().$('table[aria-label="Matching games"]');
      await expect(pane().$("aria/Games after c4")).toBeDisplayed();
      await expect(games().$$("tbody tr")).toBeElementsArrayOfSize(4);
      await app.execute(`
        const original = window.fetch;
        window.lookups = 0;
        window.fetch = function(input, options) {
          if (typeof options?.body === "string" &&
              options.body.includes("SearchDatabasePosition")) window.lookups++;
          return original.call(window, input, options);
        };
      `);
      const count = () => app.execute("return window.lookups");
      const boards = () => app.$$("header [data-board-tab]");
      const opened = () =>
        app.$('header [data-board-tab][aria-selected="true"]');
      const current = () =>
        app.$('main:not([hidden]) ol button[aria-current="true"]');
      const match = () => games().$('button[aria-label="Select Ada – Ben"]');

      await play(app, "e2", "e4", "e4");
      await expect(pane().$("aria/Games after e5")).toBeDisplayed();
      await expect(games()).toHaveText(/Ada[\s\S]*1-0[\s\S]*2024/);
      expect(await count()).toBe(1);
      await play(app, "e7", "e5", "e5");
      await expect(pane().$("p")).toHaveText("All matching games end here.");
      await expect(match()).toBeDisplayed();
      expect(await count()).toBe(2);

      await nativeClick(app, match(), "double");
      await expect(boards()).toBeElementsArrayOfSize(2);
      await expectText(() => opened(), "Ada - Ben");
      await expectText(() => current(), "e5");

      await app.$('header [data-board-tab][aria-selected="false"]').click();
      await app.keys("ArrowLeft");
      await expectText(() => current(), "e4");
      await expect(pane().$("aria/Games after e5")).toBeDisplayed();
      await nativeClick(app, match(), "double");
      await expect(boards()).toBeElementsArrayOfSize(3);
      await expectText(() => opened(), "Ada - Ben");
      await expectText(() => current(), "e4");
    });
  });

  it("keeps a whole game in view below many moves and reaches it by keyboard", async () => {
    const source = join(directory, "First moves.pgn");
    const first =
      "a3 a4 b3 b4 c3 c4 d3 d4 e3 e4 f3 f4 g3 g4 h3 h4 Na3 Nc3 Nf3 Nh3";
    writeFileSync(
      source,
      first
        .split(" ")
        .map(
          (move, index) =>
            `[White "Ada ${index + 1}"]\n[Black "Ben"]\n[Result "*"]\n\n1. ${move} *\n\n`,
        )
        .join(""),
    );
    await visitPage(directory, "Files", async (app) => {
      await expectFilePickerReady(app);
      await importPgn(app, source, browse);
      await app.$("header").$("aria/New board").click();
      await choose("View", "Add database", app);
      const pane = tile("Database", app);
      await expect(
        pane.$$('table[aria-label="Moves played"] tbody tr'),
      ).toBeElementsArrayOfSize(20);
      const games = pane.$('table[aria-label="Matching games"]');
      await expect(games.$$("tbody tr")).toBeElementsArrayOfSize(5);
      await expect(pane.$("span=1–5 of 20 games")).toBeDisplayed();
      for (const [width, height] of [
        [1280, 800],
        [640, 720],
      ] as const) {
        await app.setWindowSize(width, height);
        // Nothing has scrolled yet, so the row must fit inside every box that clips it.
        await app.waitUntil(
          async () =>
            app.execute<boolean, [WebdriverIO.Element]>(
              `const row = arguments[0].getBoundingClientRect();
               for (let box = arguments[0].parentElement; box; box = box.parentElement) {
                 if (getComputedStyle(box).overflowY === "visible") continue;
                 const edge = box.getBoundingClientRect();
                 if (row.top < edge.top - 1 || row.bottom > edge.bottom + 1) return false;
               }
               return row.height > 0 && row.bottom <= innerHeight + 1;`,
              await games.$("tbody tr").getElement(),
            ),
          { timeoutMsg: `Expected a whole game at ${width} × ${height}` },
        );
      }
      await games.$('button[aria-label="Select Ada 1 – Ben"]').click();
      await app.keys("ArrowDown");
      await expectText(() => games.$('tr[aria-selected="true"]'), /Ada 2/);
      await app.keys("Enter");
      await expect(app.$$("header [data-board-tab]")).toBeElementsArrayOfSize(
        2,
      );
      await expectText(
        () => app.$('header [data-board-tab][aria-selected="true"]'),
        "Ada 2 - Ben",
      );
    });
  });

  it("offers a named database and a separate comparison beside the engine", async () => {
    await onCollection(async (app) => {
      await app.$("header").$("aria/New board").click();
      const tools = app.$(
        'main:not([hidden]) button[aria-label="Database options"]',
      );
      const compare = app.$('main:not([hidden]) button[aria-label="Compare"]');
      await expect(compare).toHaveText("");
      await expect(compare.$("svg")).toBeDisplayed();
      expect(
        await app.execute(`
        const row = document.querySelector("main:not([hidden]) output").parentElement;
        return [...row.querySelectorAll("button")].sort((a,b) => a.getBoundingClientRect().x - b.getBoundingClientRect().x).map(button => button.getAttribute("aria-label"));
      `),
      ).toEqual([
        "Game",
        "Edit",
        "View",
        "Layout",
        "Start engine analysis",
        "Engine options",
        "Compare",
        "Database options",
        "Zobrist Cloud",
        "Cloud options",
        "Repertoire hints",
      ]);
      await tools.click();
      const menu = app.$('[role="menu"][aria-label="Database options"]');
      await expect(menu.$("button=Browse")).toBeEnabled();
      await expect(
        app.$('section[aria-label="Database comparison"]'),
      ).not.toExist();
      await menu.$("button=Browse").click();
      const reference = app.$('select[aria-label="Reference database"]');
      await expect(reference).toHaveValue(browse);
      await tools.click();
      await menu.$("button=Choose comparison sources…").click();
      await expect(
        app.$('fieldset[aria-label="Choose comparison sources"]'),
      ).toBeDisplayed();
      await app.keys("Escape");
      await app
        .$('main:not([hidden]) button[aria-label="Close comparison"]')
        .click();
      await expect(
        app.$('section[aria-label="Database comparison"]'),
      ).not.toExist();
      await expect(reference).toHaveValue(browse);
      await expect(
        app.$('section[aria-label="Engine analysis"]'),
      ).not.toExist();
    });
  });

  it("compares two collections and opens the grouped game at the matched position", async () => {
    await onCollection(async (app) => {
      const other = join(directory, "Other.zobrist");
      await importPgn(app, fixture, other);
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
      await app.setWindowSize(800, 720);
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
    await onCollection(async (app) => {
      const other = join(directory, "Other.zobrist");
      await importPgn(app, fixture, other);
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
    await onCollection(async (app) => {
      const other = join(directory, "Other.zobrist");
      await importPgn(app, fixture, other);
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

  it("uses the same frequency scale for 100 and 99 games at the minimum tile width", async () => {
    const source = join(directory, "Close counts.pgn");
    const games = (move: string) => `[Result "*"]\n\n1. ${move} *\n\n`;
    writeFileSync(source, games("e4").repeat(100) + games("d4").repeat(99));
    await visitPage(directory, "Files", async (app) => {
      await expectFilePickerReady(app);
      await importPgn(app, source, browse);
      await app.$("header").$("aria/New board").click();
      await choose("View", "Add database", app);
      const database = tile("Database", app);
      await expect(database.$("caption")).toHaveText(
        /199 games with a next move/,
      );
      const { Board } = await tiles(app);
      if (!Board) throw new Error("Missing board tile");
      const y = Board.y + 40;
      await app
        .action("pointer")
        .move({ x: Board.x + Board.width + 3, y })
        .down()
        .move({ x: 1200, y, duration: 100 })
        .up()
        .perform();
      await app.waitUntil(async () => {
        const { Database } = await tiles(app);
        return Database?.width === 270;
      });
      const bars = await inWindow<
        { count: string; track: number; filled: number }[]
      >(
        app,
        `return Array.from(document.querySelectorAll('table[aria-label="Moves played"] tbody td:nth-child(2)'), cell => {
          const track = cell.querySelector('span[aria-hidden]');
          return {
            count: cell.textContent.trim(),
            track: track.getBoundingClientRect().width,
            filled: track.firstElementChild.getBoundingClientRect().width,
          };
        })`,
      );
      expect(bars.map(({ count }) => count)).toEqual(["100", "99"]);
      const [larger, smaller] = bars;
      if (!larger || !smaller) throw new Error("Missing frequency bars");
      expect(larger.track).toBe(smaller.track);
      expect(larger.filled).toBeGreaterThan(smaller.filled);
      expect(smaller.filled).toBeGreaterThan(0);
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
    await onCollection(async (app) => {
      const other = join(directory, "Other.zobrist");
      await importPgn(app, fixture, other);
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

  it("sorts by White in both directions, keeping equal names in game order", async () => {
    await onCollection(async (app) => {
      const white = app.$(table).$("button=White");
      await white.click();
      await expectNumbers(app, [1, 4, 3, 2]);
      await white.click();
      await expectNumbers(app, [2, 3, 1, 4]);
    });
  });

  it("combines filters, clears an empty result and finds an unfinished game", async () => {
    await onCollection(async (app) => {
      await field(app, "Player").setValue("ADa");
      await expectNumbers(app, [1, 2, 4]);
      await field(app, "Event").setValue("arbor");
      await expectNumbers(app, [1, 2]);
      await field(app, "Year").setValue("2025");
      await chooseResult(app, "0-1");
      await expectNumbers(app, [2]);
      const cells = app.$$(`${table} tbody td`);
      expect(await cells.map((cell) => cell.getText())).toEqual([
        "2",
        "Cora",
        "Ada",
        "0-1",
        "2025.03.02",
        "Harbor Open",
      ]);
      const picture = await app.saveScreenshot(
        join(root, "target/e2e/database-games.png"),
      );
      expect([picture.readUInt32BE(16), picture.readUInt32BE(20)]).toEqual([
        1280, 800,
      ]);

      await chooseResult(app, "1-0");
      await expect(
        app.$('//main[not(@hidden)]//*[text()="No matching games"]'),
      ).toBeDisplayed();
      await app.$("main:not([hidden])").$("button=Clear filters").click();
      await expectNumbers(app, [1, 2, 3, 4]);
      await chooseResult(app, "*");
      await expectNumbers(app, [4]);
      await expect(app.$(`${table} tbody td:nth-child(5)`)).toHaveText("?");
    });
  });

  it("opens the filtered game's main line, comment and variation and preserves its collection", async () => {
    await onCollection(async (app) => {
      const original = readFileSync(browse);
      await chooseResult(app, "0-1");
      await expectNumbers(app, [2]);
      await nativeClick(app, app.$(`${table} tbody td:nth-child(2)`), "double");
      await expectText(
        () =>
          app.$('header [role="tab"][data-board-tab][aria-selected="true"]'),
        "Cora - Ada",
      );
      await expect(app.$("main[data-game] cg-board")).toBeDisplayed();
      await expect(app.$("aria/Previous game")).toBeDisabled();
      await expect(app.$("aria/Next game")).toBeDisabled();
      const notation = tile("Notation", app);
      const line = notation.$$("ol:not(ol ol) > li > span > button");
      expect(await line.map((move) => move.getText())).toEqual([
        "d4",
        "d5",
        "c4",
      ]);
      await expect(notation.$("span=Main reply.")).toBeDisplayed();
      const variation = notation.$("ol ol");
      await expect(variation.$("li > span > span")).toHaveText("1...");
      await expect(variation.$("button")).toHaveText("Nf6");
      await app.$("header").$("aria/Close Cora - Ada").click();
      await expect(app.$("header [data-board-tab]")).not.toExist();
      await expectSelectedCollection(app, browse);
      await expectNumbers(app, [2]);
      expect(readFileSync(browse)).toEqual(original);
    });
  });

  it("walks across the page boundary in the sorted results without growing the tab strip", async () => {
    await onCollection(async (app) => {
      const source = join(directory, "Sequence.pgn");
      writeFileSync(
        source,
        Array.from(
          { length: 101 },
          (_, index) =>
            `[White "Player ${String(101 - index).padStart(3, "0")}"]\n[Black "Guest"]\n\n1. e4 *\n`,
        ).join("\n"),
      );
      await importPgn(app, source, join(directory, "Sequence.zobrist"));
      await app.$(table).$("button=White").click();
      await expectNumbers(
        app,
        Array.from({ length: 100 }, (_, index) => 101 - index),
      );
      await app.$(table).$("aria/Preview game 2").click();
      await expect(
        app.$('main:not([hidden]) aside[aria-label="Game preview"] h2'),
      ).toHaveText("Player 100 – Guest");
      nativeKey("enter");
      const title = () =>
        app.$('header [role="tab"][data-board-tab][aria-selected="true"]');
      await expectText(() => title(), "Player 100 - Guest");
      const tabs = await app.$$('header [role="tab"][data-board-tab]').length;
      // An aria/ lookup over the whole window compares every element with every other one. Beside two lists of 100 games that takes seconds.
      await app.$('button[aria-label="Next game"]').click();
      await expectText(() => title(), "Player 101 - Guest");
      await expect(app.$('button[aria-label="Next game"]')).toBeDisabled();
      await app.$('button[aria-label="Previous game"]').click();
      await expectText(() => title(), "Player 100 - Guest");
      await expect(
        app.$$('header [role="tab"][data-board-tab]'),
      ).toBeElementsArrayOfSize(tabs);
    });
  });

  it("pages through 101 games, finds game 101 from the first page and switches collections", async () => {
    await onCollection(async (app) => {
      const source = join(directory, "League.pgn");
      const game = (white: string) =>
        `[White "${white}"]\n[Result "*"]\n\n1. e4 *\n\n`;
      writeFileSync(source, game("Ada").repeat(100) + game("Vega"));
      const league = join(directory, "League.zobrist");
      await importPgn(app, source, league);
      const firstPage = Array.from({ length: 100 }, (_, index) => index + 1);
      await expectNumbers(app, firstPage);
      const scroll = () =>
        app.execute<number, [string]>(
          "return document.querySelector(arguments[0]).parentElement.scrollTop",
          table,
        );
      await app.$(table).$("aria/Preview game 75").scrollIntoView();
      const offset = await scroll();
      expect(offset).toBeGreaterThan(0);
      await documentTab(app, browse).click();
      await expectNumbers(app, [1, 2, 3, 4]);
      await documentTab(app, league).click();
      await expectNumbers(app, firstPage);
      expect(await scroll()).toBe(offset);
      await app.$("main:not([hidden])").$("button=Next").click();
      await expectNumbers(app, [101]);
      await documentTab(app, browse).click();
      await expectNumbers(app, [1, 2, 3, 4]);
      await app.$(table).$("button=White").click();
      await expectNumbers(app, [1, 4, 3, 2]);
      await documentTab(app, league).click();
      await expectNumbers(app, [101]);
      await app.$("main:not([hidden])").$("button=Previous").click();
      await expectNumbers(app, firstPage);
      await field(app, "Player").setValue("Vega");
      await expectNumbers(app, [101]);
      await allCollections(app);
      await app
        .$('section[aria-label="Collections"]')
        .$("aria/Browse.zobrist")
        .click();
      await expectSelectedCollection(app, browse);
      await expectNumbers(app, [1, 4, 3, 2]);
      await documentTab(app, league).click();
      await expect(field(app, "Player")).toHaveValue("Vega");
      await expectNumbers(app, [101]);
    });
  });
});
