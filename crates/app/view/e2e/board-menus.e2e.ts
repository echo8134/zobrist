import { mkdtempSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect } from "@wdio/globals";
import {
  chooseBoardTool,
  expectBoard,
  play,
  showBoardPane,
  startPositionWithWhiteAtBottom,
} from "./board";
import { visitPage } from "./desktop-session";
import { pick } from "./file-picker";
import { nativeKey } from "./native-key";

const menu = (app: WebdriverIO.Browser) => app.$('main [role="menu"]');
const viewEntries = [
  "Turn the board",
  "---",
  "Engines",
  "Comments",
  "Endgame tablebase",
  "Databases",
  "---",
  "Show as tiles",
];
const entries = (app: WebdriverIO.Browser) =>
  menu(app)
    .$$('[role="menuitem"], [role="menuitemcheckbox"], hr')
    .map(async (entry) =>
      (await entry.getTagName()) === "hr"
        ? "---"
        : (await entry.getText()).replace(/\s+/g, " "),
    );

const fixture = fileURLToPath(
  new URL("../../../cli/tests/fixtures/clean.pgn", import.meta.url),
);

function onNewBoard(
  description: string,
  check: (app: WebdriverIO.Browser) => Promise<void>,
) {
  it(description, async () => {
    const work = mkdtempSync(
      fileURLToPath(
        new URL("../../../../target/board-menus-", import.meta.url),
      ),
    );
    try {
      await visitPage(work, "Files", async (app) => {
        await pick("File", fixture, app);
        await expect(app.$('section[aria-label="Selection"] h2')).toHaveText(
          "clean.pgn",
        );
        await expect(app.$("main").$("button=Game")).not.toExist();
        await app.$("header").$("aria/New board").click();
        await expect(app.$("main cg-board")).toBeDisplayed();
        await check(app);
      });
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
}

describe("the board menus", () => {
  onNewBoard(
    "shows the empty Databases pane at the end of the board column",
    async (app) => {
      await app.$("main").$("button=View").click();
      expect(await entries(app)).toEqual(viewEntries);
      const databases = menu(app).$("aria/Databases");
      await expect(databases).toHaveAttribute("aria-checked", "false");
      await expect(databases.$("svg")).not.toExist();
      await expect(app.$('main aside [aria-label="Databases"]')).not.toExist();

      await databases.click();
      const pane = app.$("main aside > :last-child");
      await expect(pane.$("h2=Databases")).toBeDisplayed();
      await expect(
        pane.$("p=No collections yet. Add one on the Databases page."),
      ).toBeDisplayed();
    },
  );

  onNewBoard(
    "shows Databases on a second board, restores it after set-up and opens its collections page",
    async (app) => {
      const pane = () => app.$('main aside [aria-label="Databases"]');
      await chooseBoardTool("View", "Databases", app);
      await expect(pane()).toBeDisplayed();
      await app.$("header").$("aria/New board").click();
      const tabs = app.$$("header [role=tab]");
      await expect(tabs).toBeElementsArrayOfSize(2);
      await expect(tabs[1]).toHaveAttribute("aria-selected", "true");
      await expect(pane()).toBeDisplayed();

      await chooseBoardTool("Edit", "Set up position…", app);
      await expect(app.$("main").$("aria/FEN")).toBeDisplayed();
      await expect(pane()).not.toExist();
      await app.$("main").$("button=Cancel").click();
      await expect(pane()).toBeDisplayed();

      await chooseBoardTool("View", "Databases", app);
      await expect(menu(app)).not.toExist();
      await expect(pane()).not.toExist();
      await app.$("nav").$("aria/Databases").click();
      await expect(app.$("main h1")).toHaveText("Databases");
      await expect(app.$("main").$("p=No collections yet.")).toBeDisplayed();
    },
  );

  onNewBoard(
    "lists the panes in View and switches on engine analysis between notation and comments",
    async (app) => {
      const view = app.$("main").$("button=View");
      await view.click();
      expect(await entries(app)).toEqual(viewEntries);
      expect(await menu(app).$("aria/Turn the board").getComputedRole()).toBe(
        "menuitem",
      );
      const nameOffset = await app.execute(`
        const left = (label) => {
          const entry = document.querySelector('[role="menu"] [aria-label="' + label + '"]');
          const name = document.createRange();
          name.selectNodeContents(document.createTreeWalker(entry, NodeFilter.SHOW_TEXT).nextNode());
          return name.getBoundingClientRect().left;
        };
        return left("Engines") - left("Turn the board");
      `);
      expect(nameOffset).toBe(0);
      for (const [name, checked] of [
        ["Engines", false],
        ["Comments", true],
        ["Endgame tablebase", false],
        ["Databases", false],
      ] as const) {
        const entry = menu(app).$(`aria/${name}`);
        expect(await entry.getComputedRole()).toBe("menuitemcheckbox");
        await expect(entry).toHaveAttribute("aria-checked", String(checked));
        if (checked) await expect(entry.$("svg")).toBeDisplayed();
        else await expect(entry.$("svg")).not.toExist();
      }

      await menu(app).$("aria/Engines").click();
      const engine = app.$('main aside [aria-label="Engine analysis"]');
      await expect(engine).toBeDisplayed();
      await expect(menu(app)).not.toExist();
      const top = await engine.getLocation("y");
      expect(await app.$("main aside ol").getLocation("y")).toBeLessThan(top);
      expect(
        await app.$('main aside [aria-label="Comment"]').getLocation("y"),
      ).toBeGreaterThan(top);
      await view.click();
      const engines = menu(app).$("aria/Engines");
      await expect(engines).toHaveAttribute("aria-checked", "true");
      await expect(engines.$("svg")).toBeDisplayed();
    },
  );

  onNewBoard(
    "lists the Edit tools in order and opens View when the pointer reaches it",
    async (app) => {
      const edit = app.$("main").$("button=Edit");
      const view = app.$("main").$("button=View");
      await expect(edit).toBeDisplayed();
      await edit.click();
      expect(await entries(app)).toEqual([
        "Undo Ctrl+Z",
        "Redo Ctrl+Y",
        "---",
        "Copy FEN",
        "Copy PGN",
        "Paste PGN…",
        "---",
        "Set up position…",
        "---",
        "Promote variation",
        "Delete variation",
        "Delete the rest",
      ]);

      await view.moveTo();
      await expect(edit).toHaveAttribute("aria-expanded", "false");
      await expect(view).toHaveAttribute("aria-expanded", "true");
      await expect(app.$$('main [role="menu"]')).toBeElementsArrayOfSize(1);
      expect(await entries(app)).toEqual(viewEntries);
    },
  );

  onNewBoard(
    "places the three menus above both the board and its column",
    async (app) => {
      const titles = app.$$('main button[aria-haspopup="menu"]');
      expect(await titles.map((button) => button.getText())).toEqual([
        "Game",
        "Edit",
        "View",
      ]);
      expect(
        await app.execute(`
      const row = document.querySelector("main output").parentElement.getBoundingClientRect();
      const board = document.querySelector("cg-board").getBoundingClientRect();
      const column = document.querySelector("main aside").getBoundingClientRect();
      const below = [...document.querySelectorAll("main *")].filter(element => {
        const rect = element.getBoundingClientRect();
        return rect.width && rect.height && rect.right <= column.left && rect.top >= board.bottom;
      });
      return [row.bottom <= board.top, row.bottom === column.top, row.left <= board.left,
        row.right === column.right, below.length];
    `),
      ).toEqual([true, true, true, true, 0]);
      await expect(
        app.$("main aside").$("aria/Show the game data"),
      ).not.toExist();
    },
  );

  onNewBoard(
    "lists the Game entries, dims both saves and closes on a second or outside click",
    async (app) => {
      const game = app.$("main").$("button=Game");
      await game.click();
      expect(await entries(app)).toEqual([
        "New game",
        "---",
        "Save Ctrl+S",
        "Save as new game",
        "---",
        "Edit game data…",
      ]);
      await expect(menu(app).$("aria/Save")).toBeDisabled();
      await expect(menu(app).$("aria/Save as new game")).toBeDisabled();
      await game.click();
      await expect(menu(app)).not.toExist();
      await game.click();
      await app.$("main cg-board").click();
      await expect(menu(app)).not.toExist();
    },
  );

  onNewBoard(
    "copies the starting FEN and shows confirmation at the right of the row",
    async (app) => {
      await chooseBoardTool("Edit", "Copy FEN", app);
      await expect(menu(app)).not.toExist();
      const status = app.$("main output");
      await expect(status).toHaveText("Copied FEN");
      expect(
        (await status.getLocation("x")) + (await status.getSize("width")),
      ).toBe(1280 - 8);
      await chooseBoardTool("Edit", "Paste PGN…", app);
      const text = app.$("main").$("aria/PGN text");
      await text.click();
      nativeKey("paste");
      await expect(text).toHaveValue(
        "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
      );
      await expect(status).toHaveText("");
    },
  );

  onNewBoard("takes back e2-e4 from Edit", async (app) => {
    await play(app, "e2", "e4", "e4");
    await chooseBoardTool("Edit", "Undo", app);
    await expect(app.$$("main aside ol li")).toBeElementsArrayOfSize(0);
    await expectBoard(startPositionWithWhiteAtBottom, app);
  });

  onNewBoard(
    "turns the board from View and turns it back from the corner icon",
    async (app) => {
      await chooseBoardTool("View", "Turn the board", app);
      await expectBoard(
        [
          "RNBKQBNR",
          "PPPPPPPP",
          "........",
          "........",
          "........",
          "........",
          "pppppppp",
          "rnbkqbnr",
        ],
        app,
      );
      await app.$("main").$("aria/Turn the board").click();
      await expectBoard(startPositionWithWhiteAtBottom, app);
    },
  );

  onNewBoard(
    "keeps only Turn the board enabled during set-up and while pasting PGN",
    async (app) => {
      for (const [action, field] of [
        ["Set up position…", "FEN"],
        ["Paste PGN…", "PGN text"],
      ] as const) {
        await chooseBoardTool("Edit", action, app);
        await expect(app.$("main").$(`aria/${field}`)).toBeDisplayed();
        for (const [name, count] of [
          ["Game", 4],
          ["Edit", 9],
        ] as const) {
          await app.$("main").$(`button=${name}`).click();
          await expect(menu(app).$$("button:disabled")).toBeElementsArrayOfSize(
            count,
          );
          await expect(menu(app).$$("button:enabled")).toBeElementsArrayOfSize(
            0,
          );
          await app.keys("Escape");
        }
        await app.$("main").$("button=View").click();
        for (const pane of [
          "Engines",
          "Comments",
          "Endgame tablebase",
          "Databases",
        ]) {
          await expect(menu(app).$(`aria/${pane}`)).toBeDisabled();
        }
        await expect(menu(app).$("aria/Turn the board")).toBeEnabled();
        await chooseBoardTool("View", "Turn the board", app);
        await expect(app.$("main .cg-wrap")).toHaveElementClass(
          action === "Set up position…"
            ? "orientation-black"
            : "orientation-white",
        );
        await app.$("main").$("button=Cancel").click();
      }
    },
  );

  onNewBoard("opens the Game data dialog for the played game", async (app) => {
    await play(app, "e2", "e4", "e4");
    await chooseBoardTool("Game", "Edit game data…", app);
    const dialog = app.$("dialog:modal");
    await expect(dialog.$("h2")).toHaveText("Game data");
    expect(await dialog.$$("button").map((button) => button.getText())).toEqual(
      ["Close"],
    );
    await dialog.$("button=Close").click();
  });

  onNewBoard(
    "skips disabled entries with the arrow keys, copies PGN on Enter and closes on Escape",
    async (app) => {
      await app.$("main").$("button=Edit").click();
      await app.keys("ArrowDown");
      await expect(menu(app).$("aria/Copy FEN")).toBeFocused();
      await app.keys("ArrowDown");
      await expect(menu(app).$("aria/Copy PGN")).toBeFocused();
      nativeKey("enter");
      await expect(app.$("main output")).toHaveText("Copied PGN");
      await app.$("main").$("button=Edit").click();
      await app.keys("Escape");
      await expect(menu(app)).not.toExist();
    },
  );

  onNewBoard(
    "closes Edit on Escape after Ctrl+Z disables the focused Undo entry",
    async (app) => {
      await play(app, "e2", "e4", "e4");
      const edit = app.$("main").$("button=Edit");
      await edit.click();
      await app.keys("ArrowDown");
      const undo = menu(app).$("aria/Undo");
      await expect(undo).toBeFocused();
      await app.keys(["Control", "z"]);
      await expect(undo).toBeDisabled();
      await expect(app.$$("main aside ol li")).toBeElementsArrayOfSize(0);
      nativeKey("escape");
      await expect(edit).toHaveAttribute("aria-expanded", "false");
    },
  );

  onNewBoard(
    "closes Edit on Escape after Shift+Tab focuses its title",
    async (app) => {
      const edit = app.$("main").$("button=Edit");
      await edit.click();
      nativeKey("shift-tab");
      await expect(edit).toBeFocused();
      await expect(edit).toHaveAttribute("aria-expanded", "true");
      nativeKey("escape");
      await expect(edit).toHaveAttribute("aria-expanded", "false");
    },
  );

  for (const key of ["ArrowLeft", "ArrowRight", "Home", "End"]) {
    onNewBoard(
      `keeps the e5 position when pressing ${key} in Edit`,
      async (app) => {
        await play(app, "e2", "e4", "e4");
        await play(app, "e7", "e5", "e5");
        await play(app, "g1", "f3", "Nf3");
        const notation = app.$("main aside ol");
        await notation.$("button=e5").click();
        await expect(notation.$("button=e5")).toHaveAttribute(
          "aria-current",
          "true",
        );
        const edit = app.$("main").$("button=Edit");
        await edit.click();
        await app.keys("ArrowDown");
        await expect(menu(app).$("aria/Undo")).toBeFocused();
        await app.keys(key);
        await expect(edit).toHaveAttribute("aria-expanded", "true");
        expect(
          await notation
            .$$('[aria-current="true"]')
            .map((move) => move.getText()),
        ).toEqual(["e5"]);
      },
    );
  }

  onNewBoard(
    "starts with notation and comments and puts the enabled tablebase last on both boards",
    async (app) => {
      const column = app.$("main aside");
      const comment = () => app.$("main aside").$("aria/Comment");
      await expect(column.$("ol")).toExist();
      await expect(comment()).toBeDisplayed();
      await expect(column.$('[aria-label="Engine analysis"]')).not.toExist();
      await expect(
        column.$('[aria-label="Lichess endgame tablebase"]'),
      ).not.toExist();

      await showBoardPane("Endgame tablebase", app);
      const tablebase = () =>
        app.$(
          'main aside > section:last-child[aria-label="Lichess endgame tablebase"]',
        );
      await expect(tablebase()).toBeDisplayed();
      expect(await tablebase().getLocation("y")).toBeGreaterThanOrEqual(
        (await comment().getLocation("y")) +
          (await comment().getSize("height")),
      );

      await app.$("header").$("aria/New board").click();
      await expect(app.$$("header [role=tab]")).toBeElementsArrayOfSize(2);
      await expect(app.$$("header [role=tab]")[1]).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await expect(comment()).toBeDisplayed();
      await expect(tablebase()).toBeDisplayed();
    },
  );

  onNewBoard(
    "lets notation fill the column and restores comments with the keyboard",
    async (app) => {
      await showBoardPane("Endgame tablebase", app);
      await chooseBoardTool("View", "Comments", app);
      await chooseBoardTool("View", "Endgame tablebase", app);
      const column = app.$("main aside");
      await expect(
        column.$('[aria-label="Lichess endgame tablebase"]'),
      ).not.toExist();
      await expect(column.$("aria/Comment")).not.toExist();
      await expect(column.$('[aria-label="Engine analysis"]')).not.toExist();
      expect(
        await app.execute(`
        const column = document.querySelector("main aside");
        return column.querySelector("ol").parentElement.getBoundingClientRect().bottom
          === column.getBoundingClientRect().bottom;
      `),
      ).toBe(true);

      await app.$("main").$("button=View").click();
      const nameOffset = await app.execute(`
        const left = (label) => {
          const entry = document.querySelector('[role="menu"] [aria-label="' + label + '"]');
          const name = document.createRange();
          name.selectNodeContents(document.createTreeWalker(entry, NodeFilter.SHOW_TEXT).nextNode());
          return name.getBoundingClientRect().left;
        };
        return left("Engines") - left("Turn the board");
      `);
      expect(nameOffset).toBe(0);
      for (const name of ["Turn the board", "Engines", "Comments"]) {
        await app.keys("ArrowDown");
        await expect(menu(app).$(`aria/${name}`)).toBeFocused();
      }
      nativeKey("enter");
      await expect(column.$("aria/Comment")).toBeDisplayed();
      await expect(menu(app)).not.toExist();
    },
  );

  onNewBoard("opens another board from Game", async (app) => {
    const tabs = app.$$("header [role=tab]");
    const count = await tabs.length;
    await chooseBoardTool("Game", "New game", app);
    await expect(tabs).toBeElementsArrayOfSize(count + 1);
    await expectBoard(startPositionWithWhiteAtBottom, app);
  });
});
