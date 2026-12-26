// Operates the desktop app and the website in the same way, photographs both and lists every
// difference that nobody intended. compare-web.sh builds both and starts this file. It is no
// part of the gate, because its name does not end in .e2e.ts.
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { type Browser, webkit } from "playwright-core";
import { freePort, makeProfile, withDesktopApp } from "./desktop-session";
import { nativePointer } from "./native-pointer";

const target = fileURLToPath(new URL("../../../../target", import.meta.url));
const demo = fileURLToPath(new URL("../../../../demo", import.meta.url));
const work = `${target}/compare-web`;
const report = `${work}/report`;

type Point = { x: number; y: number };

/** The same hands on both programs. */
type Side = {
  name: "app" | "website";
  /** Runs the body of a function in the page. */
  run<Answer>(body: string, ...values: unknown[]): Promise<Answer>;
  click(point: Point, button?: "left" | "right"): Promise<void>;
  press(key: string): Promise<void>;
  fill(field: string, text: string): Promise<void>;
  photograph(path: string): Promise<void>;
};

type Control = {
  /** What a player can tell about it: disabled, checked, selected and so on. */
  state: string;
  /** How it looks, by the name of each property. */
  look: Record<string, string>;
};
type Part = {
  x: number;
  y: number;
  width: number;
  height: number;
  ground: string;
};
/** Everything of a page that is compared. */
type Page = {
  controls: Record<string, Control>;
  texts: string[];
  parts: Record<string, Part>;
  boards: string[];
};

const shared = `
  const shown = (element) =>
    element.checkVisibility({ visibilityProperty: true }) &&
    element.getBoundingClientRect().width > 0;
  const plain = (text) => (text ?? "").replace(/\\s+/g, " ").trim();
  const controls =
    "button, a[href], input, select, textarea, [role=tab], [role=menuitem], [role=menuitemcheckbox]";
  const nameOf = (control) =>
    plain(
      control.getAttribute("aria-label") ??
        control.labels?.[0]?.textContent ??
        (control.textContent || control.placeholder || control.title),
    );
  const partOf = (element) => {
    const part = element.closest(
      "dialog, [role=dialog], [role=menu], nav, section[aria-label], header:not(section header, [role=dialog] header)",
    );
    if (!part) return "page";
    if (part.matches("header")) return "top bar";
    const name = part.getAttribute("aria-label");
    if (part.matches("nav") && name === "Pages") return "sidebar";
    if (part.matches("[role=menu]")) return "menu " + name;
    return part.matches("dialog, [role=dialog]") ? "dialog" : name;
  };
`;

const readPage = `${shared}
  const page = { controls: {}, texts: [], parts: {}, boards: [] };
  const unique = (taken, name) => {
    let free = name;
    for (let count = 2; free in taken; count += 1) free = name + " (" + count + ")";
    return free;
  };
  for (const control of document.querySelectorAll(controls)) {
    if (!shown(control)) continue;
    const states = [
      control.disabled && "disabled",
      ...["checked", "selected", "pressed", "expanded", "current"].map((state) => {
        const value = control.getAttribute("aria-" + state);
        return value && value !== "false" && state;
      }),
      control.checked && "checked",
      control.matches("input, textarea, select") && "value " + JSON.stringify(control.value),
    ];
    const { width, height } = control.getBoundingClientRect();
    const style = getComputedStyle(control);
    page.controls[unique(page.controls, partOf(control) + " › " + nameOf(control))] = {
      state: states.filter(Boolean).join(", "),
      look: {
        width: Math.round(width) + "px",
        height: Math.round(height) + "px",
        color: style.color,
        background: style.backgroundColor,
        // A round or square mark without a text has a font that nobody sees.
        ...(plain(control.textContent) && { font: style.fontWeight + " " + style.fontSize }),
      },
    };
  }
  const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (texts.nextNode()) {
    const { data, parentElement } = texts.currentNode;
    // The coordinates of a board are drawn with it.
    if (plain(data) && shown(parentElement) && !parentElement.closest(controls + ", .cg-wrap"))
      page.texts.push(partOf(parentElement) + " › " + plain(data));
  }
  const measured =
    "body, header, nav, section[aria-label], cg-board, dialog[open], [role=dialog], [role=menu]";
  for (const part of document.querySelectorAll(measured)) {
    if (!shown(part) || (part.matches("header") && partOf(part) !== "top bar")) continue;
    const name = part.matches("cg-board") ? "board" : partOf(part);
    const { x, y, width, height } = part.getBoundingClientRect();
    // Most parts are clear and show the color of what lies under them.
    let ground = part;
    const color = () => getComputedStyle(ground).backgroundColor;
    while (ground.parentElement && color() === "rgba(0, 0, 0, 0)") ground = ground.parentElement;
    page.parts[unique(page.parts, name)] = { x, y, width, height, ground: color() };
  }
  const letters = { pawn: "p", knight: "n", bishop: "b", rook: "r", queen: "q", king: "k" };
  for (const board of document.querySelectorAll("cg-board")) {
    if (!shown(board)) continue;
    const { x, y, width } = board.getBoundingClientRect();
    const rows = Array.from({ length: 8 }, () => Array(8).fill("."));
    for (const piece of board.querySelectorAll("piece:not(.ghost)")) {
      const box = piece.getBoundingClientRect();
      const letter = letters[piece.classList[1]];
      const row = rows[Math.floor(((box.y + box.height / 2 - y) * 8) / width)];
      if (row)
        row[Math.floor(((box.x + box.width / 2 - x) * 8) / width)] =
          piece.classList[0] === "white" ? letter.toUpperCase() : letter;
    }
    page.boards.push(rows.map((row) => row.join("")).join("/"));
  }
  return page;
`;

/** Answers the middle of the control with this name, or null while the page has none. */
const findControl = `${shared}
  const [name, part] = arguments;
  const found = [...document.querySelectorAll(controls)].find(
    (control) =>
      shown(control) && !control.disabled && nameOf(control) === name &&
      (part === null || partOf(control) === part),
  );
  if (!found) return null;
  // A bar can cover what lies just inside the window, so the middle comes second.
  for (const block of ["nearest", "center"]) {
    found.scrollIntoView({ block, inline: "nearest", behavior: "instant" });
    const { x, y, width, height } = found.getBoundingClientRect();
    const point = { x: Math.floor(x + width / 2), y: Math.floor(y + height / 2) };
    const hit = document.elementFromPoint(point.x, point.y);
    // A label or a picture of the control may take the click for it.
    if (hit && (found.contains(hit) || found.labels?.[0]?.contains(hit))) return point;
  }
  return null;
`;

const findSquare = `
  const board = [...document.querySelectorAll("cg-board")].find((board) => board.checkVisibility());
  if (!board) return null;
  const { x, y, width } = board.getBoundingClientRect();
  const column = "abcdefgh".indexOf(arguments[0][0]) + 0.5;
  const row = 8.5 - Number(arguments[0][1]);
  const turned = board.closest(".orientation-black") !== null;
  return {
    x: Math.floor(x + ((turned ? 8 - column : column) * width) / 8),
    y: Math.floor(y + ((turned ? 8 - row : row) * width) / 8),
  };
`;

async function pointOf(
  side: Side,
  what: string,
  script: string,
  ...values: unknown[]
) {
  for (const start = Date.now(); Date.now() < start + 2500; await sleep(50)) {
    const point = await side.run<Point | null>(script, ...values);
    if (point) return point;
  }
  throw new Error(`there is no ${what}`);
}

async function press(side: Side, name: string, part: string | null = null) {
  const what = part ? `“${name}” in ${part}` : `“${name}”`;
  await side.click(await pointOf(side, what, findControl, name, part));
}

async function openMenuOf(side: Side, name: string, part: string) {
  const what = `“${name}” in ${part}`;
  await side.click(await pointOf(side, what, findControl, name, part), "right");
}

/** Plays moves like "e2e4 c7c5" by clicks on the board. */
async function play(side: Side, moves: string) {
  for (const move of moves.split(" ")) {
    const { boards, controls } = await settled(side);
    for (const square of [move.slice(0, 2), move.slice(2)])
      await side.click(await pointOf(side, "board", findSquare, square));
    // The board shows a move before Rust has answered. Only then does the notation have it.
    for (const start = Date.now(); ; await sleep(50)) {
      const now = await side.run<Page>(readPage);
      if (
        now.boards.join() !== boards.join() &&
        JSON.stringify(now.controls) !== JSON.stringify(controls)
      )
        break;
      if (Date.now() > start + 3000)
        throw new Error(`the board does not take the move ${move}`);
    }
  }
}

/** Lets the page draw twice, because sizes that follow the window change while it draws. */
async function drawn(side: Side) {
  await side.run(`
    delete document.documentElement.dataset.drawn;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      document.documentElement.dataset.drawn = "";
    }));
  `);
  for (const start = Date.now(); Date.now() < start + 5000; await sleep(20))
    if (await side.run("return 'drawn' in document.documentElement.dataset"))
      return;
  throw new Error("the page does not draw");
}

/** Reads the page as soon as nothing on it moves any more. */
async function settled(side: Side) {
  let before = "";
  for (let attempt = 0; attempt < 25; attempt += 1) {
    await drawn(side);
    const page = await side.run<Page>(readPage);
    const now = JSON.stringify(page);
    if (now === before) return page;
    before = now;
    await sleep(120);
  }
  throw new Error("the page does not come to rest");
}

type Scene = {
  name: string;
  /** The website shows the frame of the desktop app on a wide window and the app of a phone on a narrow one. */
  window: "wide" | "narrow";
  steps: Record<string, (side: Side) => Promise<void>>;
};
const sizes = {
  wide: { width: 1440, height: 900 },
  narrow: { width: 320, height: 640 },
};

const newBoard = (side: Side) => press(side, "New board", "top bar");
const sicilian = async (side: Side) => {
  await newBoard(side);
  await play(side, "e2e4 c7c5 g1f3 d7d6");
};
const menu = (name: string) => async (side: Side) => {
  await side.press("Escape");
  await press(side, name);
};
const choose = (menuName: string, entry: string) => async (side: Side) => {
  await press(side, menuName);
  await press(side, entry, `menu ${menuName}`);
};
const page = (name: string) => (side: Side) => press(side, name, "sidebar");
const nothing = async () => {};

const scenes: Scene[] = [
  {
    name: "play a game",
    window: "wide",
    steps: {
      "after the start": nothing,
      "a new board": newBoard,
      "four moves": (side) => play(side, "e2e4 c7c5 g1f3 d7d6"),
      "two moves back": async (side) => {
        await side.press("ArrowLeft");
        await settled(side);
        await side.press("ArrowLeft");
      },
      "a variation": (side) => play(side, "b1c3"),
      undo: (side) => press(side, "Undo"),
      redo: (side) => press(side, "Redo"),
      "the board turned": (side) => press(side, "Turn the board"),
    },
  },
  {
    name: "open every menu",
    window: "wide",
    steps: {
      "four moves": sicilian,
      ...Object.fromEntries(
        [
          "Game",
          "Edit",
          "View",
          "Layout",
          "Analysis",
          "Training",
          "Engine options",
          "Database options",
          "Cloud options",
          "Application menu",
        ].map((name) => [name, menu(name)]),
      ),
    },
  },
  {
    name: "annotate a move",
    window: "wide",
    steps: {
      "four moves": sicilian,
      "the menu of a move": (side) => openMenuOf(side, "Nf3", "Notation"),
      "the comment field": async (side) => {
        await side.press("Escape");
        await choose("View", "Comments")(side);
      },
      "a comment": (side) => side.fill("Comment", "Black prepares Nf6."),
      "a good move": (side) => press(side, "Good move"),
    },
  },
  {
    name: "arrange the tiles",
    window: "wide",
    steps: {
      "four moves": sicilian,
      "with the engine": choose("View", "Engine"),
      "with a database": choose("View", "Add database"),
      "with the evaluation graph": choose("View", "Evaluation graph"),
      "arranged automatically": choose("Layout", "Arrange automatically"),
      "without the notation": choose("View", "Notation"),
    },
  },
  {
    name: "work with two boards",
    window: "wide",
    steps: {
      "four moves": sicilian,
      "a second board": async (side) => {
        await newBoard(side);
        await play(side, "d2d4 g8f6");
      },
      "the split view": (side) => press(side, "Open in split view", "top bar"),
    },
  },
  {
    name: "paste a game and set up a position",
    window: "wide",
    steps: {
      "the field for a PGN": async (side) => {
        await newBoard(side);
        await choose("Edit", "Paste PGN…")(side);
      },
      "the pasted game": async (side) => {
        await side.fill(
          "PGN text",
          '[White "Anna Example"]\n[Black "Ben Example"]\n\n1. e4 e5 2. Nf3 {A knight.} Nc6 (2... d6 3. d4) 3. Bb5! a6 *',
        );
        await press(side, "Open as new game");
      },
      "the game data": choose("Game", "Edit game data…"),
      "a position to set up": async (side) => {
        await side.press("Escape");
        await choose("Edit", "Set up position…")(side);
      },
    },
  },
  {
    name: "visit every page",
    window: "wide",
    steps: Object.fromEntries(
      [
        "Files",
        "Events",
        "Engines",
        "Opening repertoire",
        "My games",
        "Tactics",
        "Feedback",
        "User",
        "Settings",
        "Assistant",
      ].map((name) => [name, page(name)]),
    ),
  },
  {
    name: "choose colours",
    window: "wide",
    steps: {
      "four moves": sicilian,
      "the settings": page("Settings"),
      "the themes": (side) => press(side, "Theme"),
      "the light theme": (side) => press(side, "Light"),
      "the board in the light theme": (side) =>
        press(side, "New game, not saved", "top bar"),
    },
  },
  {
    name: "play on a phone",
    window: "narrow",
    steps: {
      "after the start": nothing,
      "four moves": (side) => play(side, "e2e4 c7c5 g1f3 d7d6"),
      "two moves back": (side) => press(side, "Nf3", "Notation"),
      undo: (side) => press(side, "Undo"),
      "the board turned": (side) => press(side, "Turn the board"),
      "the question before a new game": async (side) => {
        // The bar of the website has more to offer, so a menu holds its new game.
        if (side.name === "website") await press(side, "More");
        await press(side, "New game");
      },
      "the game kept": (side) => press(side, "Cancel"),
      "the position search": (side) => press(side, "Position search"),
      "the databases": (side) => press(side, "Databases"),
    },
  },
];

/** Differences that belong there. The report names those that no longer show up. */
const intended: {
  difference: RegExp;
  why: string;
  /** Where it belongs, if not in both. */
  window?: Scene["window"];
}[] = [
  {
    difference:
      /sidebar › (Events|Opening repertoire|My games)$|“(Events|Opening repertoire|My games)” in sidebar$/,
    why: "The server has nothing for these pages yet.",
  },
  {
    difference: /sidebar › Assistant$|“Assistant” in sidebar$/,
    why: "The Assistant needs the player's own key, which the app keeps on the computer.",
  },
  {
    difference: /^extra control: (sidebar › Administration|.+ › Sign out)$/,
    why: "Only the website has accounts to sign out from and to manage.",
  },
  {
    difference: / control: page › (Local library|Endgame tablebases)$/,
    why: "These settings are about folders on the computer.",
  },
  {
    difference:
      /^extra (control|text): Theme › System|^other (state: Theme › Dark|place: Theme) /,
    why: "Without a choice the website follows the system and the app is dark.",
  },
  {
    difference: / control: page › (Open a file…|Create a database…)$/,
    why: "The website keeps analyses in the account and opens no files of the computer.",
  },
  {
    difference:
      /“(Position search|Databases)”$| control: (page › (Notation|Position search)|top bar › Databases)$/,
    why: "A phone keeps its databases on the device. The website has none there, so Notation needs no tab.",
    window: "narrow",
  },
  {
    difference: /^extra control: page › (Notation|Cloud)$/,
    why: "The app on a phone has no Cloud. On the website it shares the place under the board.",
    window: "narrow",
  },
  {
    difference:
      /^(missing control: top bar › New game|extra control: top bar › More)$| text: Notation › Play a move or paste a PGN from the /,
    why: "The website also pastes and copies games on a phone, so a menu holds that and the new game.",
    window: "narrow",
  },
  {
    difference: /^extra control: top bar › (Save|Files)$/,
    why: "The app keeps the one game of a phone by itself. The website saves games in the account.",
    window: "narrow",
  },
  {
    difference:
      / (control|text): ((Engines?|menu Engine options) › (engine|Engine A|Stockfish\b.*)|Engine analysis › ((Settings for )?(engine|Engine A|Stockfish\b.*)|Analysing…|depth \d.*|[+-]\d.*))$/,
    why: "The website has one engine of its own, and the app has the engine of this test.",
  },
  {
    difference:
      / control: (Engine analysis › Show Lichess line|menu Engine options › (Lichess Engine|ChessDB))$/,
    why: "The app itself asks the engines of Lichess and ChessDB. Nothing on the website does that yet, see #899.",
  },
  {
    difference: / control: menu Engine options › (Add|Install) engine…$/,
    why: "A browser can neither start nor install programs of the computer.",
  },
];

/**
 * The two builds of WebKit differ a little in the width of a text and the height of a field. So a
 * size may be off by 2%, and what stands after it by a few pixels.
 */
const near = (one: number, other: number) =>
  Math.abs(one - other) <= Math.max(3, one / 50);
const samePlace = (name: string, one: Part, other: Part) =>
  Math.abs(one.x - other.x) <= 6 &&
  Math.abs(one.y - other.y) <= 6 &&
  (["width", "height"] as const).every((side) =>
    /^(board|top bar|sidebar)/.test(name)
      ? Math.abs(one[side] - other[side]) <= 3
      : near(one[side], other[side]),
  );

/** Lists what a player sees on one side only or in another way. */
function differences(app: Page, website: Page) {
  const found: string[] = [];
  const missing = (kind: string, inApp: string[], onWebsite: string[]) => {
    for (const each of inApp)
      if (!onWebsite.includes(each)) found.push(`missing ${kind}: ${each}`);
    for (const each of onWebsite)
      if (!inApp.includes(each)) found.push(`extra ${kind}: ${each}`);
  };
  missing("control", Object.keys(app.controls), Object.keys(website.controls));
  missing("text", app.texts, website.texts);
  missing("part", Object.keys(app.parts), Object.keys(website.parts));
  for (const [name, control] of Object.entries(app.controls)) {
    const other = website.controls[name];
    if (!other) continue;
    if (control.state !== other.state)
      found.push(
        `other state: ${name} is ${control.state || "plain"} in the app and ${other.state || "plain"} on the website`,
      );
    for (const [property, value] of Object.entries(control.look))
      if (
        value !== other.look[property] &&
        !(
          property === "width" &&
          near(
            Number.parseInt(value, 10),
            Number.parseInt(other.look[property] ?? "", 10),
          )
        )
      )
        found.push(
          `other look: ${name} has ${property} ${value} in the app and ${other.look[property]} on the website`,
        );
  }
  const place = ({ x, y, width, height }: Part) =>
    `${Math.round(width)} × ${Math.round(height)} at ${Math.round(x)}, ${Math.round(y)}`;
  for (const [name, part] of Object.entries(app.parts)) {
    const other = website.parts[name];
    if (!other) continue;
    if (!samePlace(name, part, other))
      found.push(
        `other place: ${name} is ${place(part)} in the app and ${place(other)} on the website`,
      );
    if (part.ground !== other.ground)
      found.push(
        `other ground: ${name} is ${part.ground} in the app and ${other.ground} on the website`,
      );
  }
  if (app.boards.join() !== website.boards.join())
    found.push(
      `other position: ${app.boards.join(" and ")} in the app and ${website.boards.join(" and ")} on the website`,
    );
  return found;
}

function desktop(app: WebdriverIO.Browser): Side {
  return {
    name: "app",
    run: async <Answer>(body: string, ...values: unknown[]) =>
      (await app.execute(body, ...values)) as Answer,
    // The driver's own click sends no press, and a right click not at all.
    click: async ({ x, y }, button = "left") => {
      const corner = String(
        await app.execute("return [screenX, screenY].join(' ')"),
      )
        .split(" ")
        .map(Number);
      nativePointer(
        "move",
        String((corner[0] ?? 0) + x),
        String((corner[1] ?? 0) + y),
        "click",
        button === "left" ? "1" : "3",
        "1",
      );
    },
    press: (key) => app.keys(key),
    fill: (field, text) => app.$(`aria/${field}`).setValue(text),
    photograph: async (path) => {
      await app.saveScreenshot(path);
    },
  };
}

/** Starts the server with one player, who may search the demo games. */
async function startWebsite() {
  const folder = mkdtempSync(join(work, "website-"));
  execFileSync(`${target}/debug/zobrist`, [
    "database",
    "create",
    `${demo}/reference.pgn`,
    join(folder, "games.zobrist"),
  ]);
  const code = randomBytes(32).toString("hex");
  writeFileSync(
    join(folder, "config.json"),
    JSON.stringify({
      collections: [
        { id: "archive", name: "Zobrist Complete", path: "games.zobrist" },
      ],
      users: [
        {
          id: "player",
          name: "Test Player",
          codeSha256: createHash("sha256").update(code).digest("hex"),
          collections: ["archive"],
        },
      ],
    }),
  );
  const port = await freePort();
  const server = spawn(
    `${target}/debug/zobrist-server`,
    ["--config", "config.json", "--port", `${port}`, "--web", `${target}/web`],
    { cwd: folder, stdio: ["ignore", "ignore", "inherit"] },
  );
  const address = `http://127.0.0.1:${port}/`;
  for (let attempt = 0; ; attempt += 1) {
    if (await fetch(address).catch(() => undefined)) break;
    if (attempt === 100) throw new Error("The server does not answer");
    await sleep(100);
  }
  return { address, code, server, folder };
}
type Website = Awaited<ReturnType<typeof startWebsite>>;

/** Signs in and shows the website in a window of its own, so nothing of another scene is left. */
async function visitWebsite(
  browser: Browser,
  { address, code }: Website,
  size: (typeof sizes)["wide"],
  visit: (side: Side) => Promise<void>,
) {
  // Without a choice the app is dark and the website follows the system.
  const context = await browser.newContext({
    viewport: size,
    colorScheme: "dark",
  });
  // The app starts for a player who knows it, and so does the website.
  await context.addInitScript(
    "localStorage.setItem('zobrist.welcomed', 'true')",
  );
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    await page.goto(`${address}?access-code`);
    await page.locator("input[type=password]").fill(code);
    await page.keyboard.press("Enter");
    await page
      .locator("cg-board, nav")
      .filter({ visible: true })
      .first()
      .waitFor();
    await visit({
      name: "website",
      run: async (body, ...values) => {
        const script = await page.evaluateHandle<
          (...values: unknown[]) => never
        >(`(function () {${body}})`);
        return script.evaluate((run, values) => run(...values), values);
      },
      click: ({ x, y }, button = "left") => page.mouse.click(x, y, { button }),
      press: (key) => page.keyboard.press(key),
      fill: (field, text) =>
        page.getByRole("textbox", { name: field, exact: true }).fill(text),
      photograph: async (path) => {
        await page.screenshot({ path });
      },
    });
  } finally {
    await context.close();
  }
}

/** Starts the app without any boards or settings of another scene. */
async function visitApp(
  window: Scene["window"],
  visit: (side: Side) => Promise<void>,
) {
  const { width, height } = sizes[window];
  const data = mkdtempSync(join(work, "app-"));
  // The website and the app on a phone bring an engine, so the app on a computer gets one too.
  const engine = join(data, "engine");
  copyFileSync(new URL("./analysis-engine.sh", import.meta.url), engine);
  chmodSync(engine, 0o700);
  makeProfile(data);
  writeFileSync(
    join(data, "io.github.echo8134.zobrist.nightly", "engines.json"),
    JSON.stringify([engine]),
  );
  try {
    await withDesktopApp(
      data,
      async (app) => {
        await app.setWindowSize(width, height);
        await app.waitUntil(async () =>
          app.execute(
            "return innerWidth === arguments[0] && innerHeight === arguments[1]",
            width,
            height,
          ),
        );
        // A phone never changes its size, so its page opens in a window that has it already.
        if (window === "narrow") {
          await app.execute("location.href = 'phone.html'");
          await app.$("cg-board").waitForDisplayed();
        }
        await visit(desktop(app));
      },
      {},
      "terminate process",
    );
  } finally {
    rmSync(data, { recursive: true, force: true });
  }
}

type Result = {
  scene: string;
  step: string;
  pictures: [app: string, website: string];
  unexpected: string[];
  expected: string[];
};
const results: Result[] = [];
/** What an earlier scene has reported needs no second mention in the log. */
const reported = new Set<string>();

const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

const escaped = (text: string) =>
  text.replace(/[&<>"]/g, (letter) => `&#${letter.charCodeAt(0)};`);

function writeReport() {
  const image = (picture: string) => `<img src="${picture}" alt="">`;
  const list = (title: string, entries: string[]) =>
    entries.length
      ? `<details><summary>${title}: ${entries.length}</summary><ul>${entries.map((entry) => `<li>${escaped(entry)}</li>`).join("")}</ul></details>`
      : "";
  const steps = new Map<string, number>();
  for (const { unexpected } of results)
    for (const entry of unexpected)
      steps.set(entry, (steps.get(entry) ?? 0) + 1);
  const unused = intended.filter(
    ({ difference }) =>
      !results.some(({ expected }) =>
        expected.some((entry) => difference.test(entry)),
      ),
  );
  writeFileSync(
    `${report}/report.html`,
    `<!doctype html><meta charset="utf-8"><title>Desktop app and website</title>
<style>body{font:15px/1.5 system-ui;margin:2rem}.pictures{display:flex;gap:1rem}.pictures>*{flex:1;min-width:0}img{width:100%;display:block}.overlaid{position:relative;isolation:isolate}.overlaid img+img{position:absolute;inset:0;mix-blend-mode:difference}</style>
<h1>Desktop app, website and what changes between them</h1>
<p>In the third picture everything that looks the same is black.</p>
${list(
  "Everything that nobody intended, with the number of steps that show it",
  [...steps].map(([entry, count]) => `${count} × ${entry}`),
)}
${list(
  "Intended differences that did not show up",
  unused.map(({ why }) => why),
)}
${results
  .map(
    ({ scene, step, pictures, unexpected, expected }) =>
      `<h2>${escaped(`${scene}: ${step}`)}</h2><div class="pictures">${pictures.map(image).join("")}<div class="overlaid">${pictures.map(image).join("")}</div></div>
${list("Not intended", unexpected)}${list("Intended", expected)}`,
  )
  .join("\n")}`,
  );
}

describe("the website beside the desktop app", () => {
  let browser: Browser;
  let website: Website & { server: ChildProcess };

  before(async () => {
    rmSync(report, { recursive: true, force: true });
    mkdirSync(report, { recursive: true });
    website = await startWebsite();
    // The app draws with WebKit too, so a difference comes from zobrist and not from the engine.
    browser = await webkit.launch();
  });

  after(async () => {
    writeReport();
    await browser?.close();
    website?.server.kill();
    if (website) rmSync(website.folder, { recursive: true, force: true });
  });

  for (const [number, { name, window, steps }] of scenes.entries()) {
    it(`${name}`, async () => {
      /** The page after each step, or why the step was not possible. */
      const walk = async (side: Side) => {
        const pages: { page: Page; problem?: string }[] = [];
        for (const [index, [step, run]] of Object.entries(steps).entries()) {
          let problem: string | undefined;
          try {
            await run(side);
          } catch (error) {
            // Playwright adds its log below the first line.
            [problem] = errorText(error).split("\n");
            if (side.name === "app")
              throw new Error(`The app cannot do “${step}”: ${problem}`);
          }
          const page = await settled(side);
          await side.photograph(
            `${report}/${number + 1}-${index + 1}-${side.name}.png`,
          );
          pages.push(problem === undefined ? { page } : { page, problem });
          // A menu that lacks an entry is still open and would swallow the next step.
          if (problem !== undefined) await side.press("Escape");
        }
        return pages;
      };
      let inApp: Awaited<ReturnType<typeof walk>> = [];
      let onWebsite: typeof inApp = [];
      await Promise.all([
        visitApp(window, async (side) => {
          inApp = await walk(side);
        }),
        visitWebsite(browser, website, sizes[window], async (side) => {
          onWebsite = await walk(side);
        }),
      ]);
      let count = 0;
      const log: string[] = [];
      for (const [index, step] of Object.keys(steps).entries()) {
        const app = inApp[index];
        const web = onWebsite[index];
        if (!app || !web) throw new Error(`“${step}” is missing`);
        const found = web.problem
          ? [`impossible step: ${web.problem}`]
          : differences(app.page, web.page);
        const isIntended = (entry: string) =>
          intended.some(
            ({ difference, window: only = window }) =>
              only === window && difference.test(entry),
          );
        const result: Result = {
          scene: name,
          step,
          pictures: [
            `${number + 1}-${index + 1}-app.png`,
            `${number + 1}-${index + 1}-website.png`,
          ],
          unexpected: found.filter((entry) => !isIntended(entry)),
          expected: found.filter(isIntended),
        };
        results.push(result);
        for (const entry of result.unexpected) {
          count += 1;
          if (!reported.has(entry)) log.push(`${step}: ${entry}`);
          reported.add(entry);
        }
      }
      if (count)
        throw new Error(
          `${count} differences that nobody intended, see ${report}/report.html. New in this scene: ${log.length}\n${log.join("\n")}`,
        );
    }).timeout(180_000);
  }
});
