import { Fragment, isValidElement, type ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ApiError, type Client, type Game, type Matches } from "./api";
import { References } from "./References";

// Tests run without a browser. These hooks keep state between drawings and run the effects
// after each one, so a test presses the controls of the view and reads what it shows next.
const hooks = vi.hoisted(() => ({
  states: [] as unknown[],
  effects: [] as {
    dependencies: readonly unknown[] | undefined;
    cleanup: unknown;
  }[],
  nextState: 0,
  nextEffect: 0,
  waiting: [] as (() => void)[],
  changed: false,
}));
vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  function useEffect(run: () => unknown, dependencies?: readonly unknown[]) {
    const index = hooks.nextEffect++;
    const previous = hooks.effects[index];
    if (
      previous?.dependencies &&
      dependencies?.length === previous.dependencies.length &&
      dependencies.every((value, at) =>
        Object.is(value, previous.dependencies?.[at]),
      )
    )
      return;
    hooks.waiting.push(() => {
      if (typeof previous?.cleanup === "function") previous.cleanup();
      hooks.effects[index] = { dependencies, cleanup: run() };
    });
  }
  return {
    ...react,
    useState(initial: unknown) {
      const index = hooks.nextState++;
      if (index === hooks.states.length) hooks.states.push(initial);
      return [
        hooks.states[index],
        (value: unknown) => {
          hooks.states[index] = value;
          hooks.changed = true;
        },
      ];
    },
    useRef: (current: unknown) => ({ current }),
    useEffect,
    useLayoutEffect: useEffect,
  };
});
vi.mock("../board/Board", async () => {
  const { createElement } = await import("react");
  return {
    ReadOnlyBoard: (props: object) => createElement("figure", props),
  };
});

/** A part of the page as drawn, with what the tests read from it. */
type Shown = {
  type: string;
  props: {
    children?: ReactNode;
    hidden?: boolean;
    className?: string;
    role?: string;
    title?: string;
    disabled?: boolean;
    onClick?: (event: object) => void;
    fen?: string;
    bottomSide?: string;
    "aria-label"?: string;
    "aria-current"?: string;
    "aria-pressed"?: boolean;
    "aria-busy"?: boolean;
  };
  children: (Shown | string)[];
};

function expand(node: ReactNode): (Shown | string)[] {
  if (Array.isArray(node)) return node.flatMap(expand);
  if (typeof node === "string" || typeof node === "number")
    return [String(node)];
  if (!isValidElement<Shown["props"]>(node)) return [];
  const { type, props } = node;
  if (type === Fragment) return expand(props.children as ReactNode);
  if (typeof type === "function")
    return expand((type as (props: object) => ReactNode)(props));
  if (typeof type !== "string") return [];
  // What a hidden part holds is out of the player's reach.
  if (props.hidden) return [];
  return [{ type, props, children: expand(props.children as ReactNode) }];
}

function all(parts: (Shown | string)[]): Shown[] {
  return parts.flatMap((part) =>
    typeof part === "string" ? [] : [part, ...all(part.children)],
  );
}

function text(part: Shown | string): string {
  return typeof part === "string" ? part : part.children.map(text).join("");
}

const start = {
  san: "",
  fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
};
const e4 = {
  san: "e4",
  fen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
};
const e5 = {
  san: "e5",
  fen: "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2",
};
const knight = {
  san: "Nf3",
  fen: "rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2",
};
const afterNc6 =
  "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3";
const lateKnight =
  "rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 3";

const ada: Game = {
  white: "Ada",
  black: "Ben",
  result: "1-0",
  event: "Cup",
  pgn: "1. e4 e5 2. Nf3 Nc6 1-0",
  positions: [start, e4, e5, knight, { san: "Nc6", fen: afterNc6 }],
};
// The second game loses a move on the way, so its match stands two plies later.
const cy: Game = {
  white: "Cy",
  black: "?",
  result: "1/2-1/2",
  event: "Open",
  pgn: "1. e3 e6 2. e4 e5 3. Nf3 1/2-1/2",
  positions: [
    start,
    {
      san: "e3",
      fen: "rnbqkbnr/pppppppp/8/8/8/4P3/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
    },
    {
      san: "e6",
      fen: "rnbqkbnr/pppp1ppp/4p3/8/8/4P3/PPPP1PPP/RNBQKBNR w KQkq - 0 2",
    },
    {
      san: "e4",
      fen: "rnbqkbnr/pppp1ppp/4p3/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 2",
    },
    {
      san: "e5",
      fen: "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 3",
    },
    { san: "Nf3", fen: lateKnight },
  ],
};
const rows: Matches["games"] = [
  { number: 11, ...ada, year: 2024, ply: 3 },
  { number: 12, ...cy, year: null, ply: 5 },
];
const replies = new Map([
  [start.fen, e4],
  [e4.fen, e5],
  [e5.fen, knight],
]);

/** The server's answers: two pages of matches for every position, the second with two games. */
const position = vi.fn(
  async (_collection: string, page: number, fen = start.fen) => {
    const reply = replies.get(fen);
    return {
      fen,
      moves: reply
        ? [{ ...reply, games: 102, white: 40, draws: 30, black: 32 }]
        : [],
      games:
        page === 2
          ? rows
          : Array.from({ length: 100 }, (_, index) => ({
              ...rows[0],
              number: 100 + index,
            })),
      total: 102,
    } as Matches;
  },
);
const game =
  vi.fn<
    (collection: string, number: number, signal?: AbortSignal) => Promise<Game>
  >();
const analyze = vi.fn();
const keys = new Set<(event: KeyboardEvent) => void>();
const scrollTo = vi.fn();

class Element {
  isContentEditable = false;
  constructor(private readonly field: boolean) {}
  closest() {
    return this.field ? this : null;
  }
}

let view: (Shown | string)[] = [];
let visible = true;

const api = { position, game } as unknown as Client;
const collections = [{ id: "rapid", name: "Rapid" }];

function draw() {
  let drawings = 0;
  do {
    if (++drawings > 20) throw new Error("The view never comes to rest.");
    hooks.changed = false;
    hooks.nextState = 0;
    hooks.nextEffect = 0;
    view = expand(
      <References
        api={api}
        collections={collections}
        analyze={analyze}
        shown={visible}
      />,
    );
    for (const run of hooks.waiting.splice(0)) run();
  } while (hooks.changed);
}

/** Draws what a press changed, lets the answers of the server arrive, and draws those. */
async function settle() {
  draw();
  await new Promise((done) => setTimeout(done));
  draw();
}

/** The one button with this accessible name, or with this title where its text is a table row. */
function button(name: string) {
  const found = all(view).filter(
    (part) =>
      part.type === "button" &&
      [
        part.props["aria-label"] ?? text(part).trim(),
        part.props.title,
      ].includes(name),
  );
  expect(found, `buttons named ${name}`).toHaveLength(1);
  return found[0] as Shown;
}

/** The parts from the outermost one down to the given part. */
function pathTo(target: Shown, parts = view): Shown[] {
  for (const part of parts) {
    if (typeof part === "string") continue;
    if (part === target) return [part];
    const inner = pathTo(target, part.children);
    if (inner.length) return [part, ...inner];
  }
  return [];
}

/** A click on an enabled button, which rises through the parts around it as in a browser. */
async function press(name: string) {
  const target = button(name);
  expect(target.props.disabled ?? false).toBe(false);
  const heard = pathTo(target)
    .reverse()
    .flatMap(({ props }) => (props.onClick ? [props.onClick] : []));
  expect(heard).not.toEqual([]);
  for (const hear of heard) hear({});
  await settle();
}

async function key(name: string, event: object = {}) {
  const pressed = {
    key: name,
    target: new Element(false),
    preventDefault: vi.fn(),
    ...event,
  };
  for (const listener of [...keys])
    listener(pressed as unknown as KeyboardEvent);
  await settle();
  return pressed.preventDefault.mock.calls.length;
}

const disabled = (name: string) => button(name).props.disabled === true;

function board() {
  const [squares] = all(view).filter(({ type }) => type === "figure");
  return squares?.props;
}

/** The accessible names and texts of the player rows, from the top of the board down. */
function players() {
  const lines: string[][] = [];
  const diagram = all(view).find(({ props }) => props.className === "diagram");
  for (const part of all(diagram?.children ?? [])) {
    if (part.type === "nav") break;
    if (part.type !== "span") continue;
    const name = part.props["aria-label"] as string | undefined;
    if (name?.endsWith(" player")) lines.push([]);
    lines.at(-1)?.push(name ?? text(part));
  }
  return lines;
}

const currentMoves = () =>
  all(view)
    .filter(({ type, props }) => type === "button" && props["aria-current"])
    .map((move) => text(move));

const gameList = () =>
  all(view).find(
    ({ type, props }) => type === "nav" && props["aria-label"] === "Game list",
  );

/** What the game list control says, or nothing while no game is open. */
const listed = () => {
  const list = gameList();
  return list && text(list);
};

const alerts = () =>
  all(view)
    .filter(({ props }) => props.role === "alert")
    .map((alert) => text(alert).trim());

/** The explored position after 1. e4 e5 2. Nf3 on the second page of its matches. */
async function secondPage() {
  draw();
  await settle();
  for (const move of ["e4", "e5", "Nf3"]) await press(`Play ${move}`);
  await press("Next page");
}

const open = (row: number, players: string, event: string) =>
  press(`#${row} · ${players} · ${event}`);

beforeEach(() => {
  hooks.states.length = 0;
  hooks.effects.length = 0;
  hooks.waiting.length = 0;
  keys.clear();
  visible = true;
  position.mockClear();
  analyze.mockClear();
  game.mockReset().mockImplementation(async (_collection, number) => {
    const found = number === 11 ? ada : number === 12 ? cy : undefined;
    if (!found) throw new ApiError(404, "Game not found");
    return found;
  });
  vi.stubGlobal("window", { scrollTo });
  vi.stubGlobal("HTMLElement", Element);
  vi.stubGlobal("document", {
    addEventListener: (_: string, listener: (event: KeyboardEvent) => void) =>
      keys.add(listener),
    removeEventListener: (
      _: string,
      listener: (event: KeyboardEvent) => void,
    ) => keys.delete(listener),
  });
});

afterEach(() => vi.unstubAllGlobals());

test("the game controls visit the next and the previous match of the page, each on its match, and return to the same results", async () => {
  await secondPage();
  expect(listed()).toBeUndefined();
  await open(11, "Ada vs Ben", "Cup");
  expect(listed()).toBe("Game 1 of 2");
  expect(disabled("Previous game")).toBe(true);
  expect(disabled("Next game")).toBe(false);
  expect(board()).toEqual({ fen: knight.fen, bottomSide: "white" });
  expect(currentMoves()).toEqual(["2. Nf3"]);

  // Leave the match, so the next game has to find its own.
  await press("Previous move");
  expect(board()?.fen).toBe(e5.fen);
  await press("Next game");
  expect(
    game.mock.calls.map(([collection, number]) => [collection, number]),
  ).toEqual([
    ["rapid", 11],
    ["rapid", 12],
  ]);
  expect(listed()).toBe("Game 2 of 2");
  expect(disabled("Previous game")).toBe(false);
  expect(disabled("Next game")).toBe(true);
  expect(board()).toEqual({ fen: lateKnight, bottomSide: "white" });
  expect(currentMoves()).toEqual(["3. Nf3"]);

  await press("Previous game");
  expect(listed()).toBe("Game 1 of 2");
  expect(board()).toEqual({ fen: knight.fen, bottomSide: "white" });
  expect(currentMoves()).toEqual(["2. Nf3"]);

  const asked = position.mock.calls.length;
  await press("Back to matches");
  expect(listed()).toBeUndefined();
  expect(board()).toEqual({ fen: knight.fen, bottomSide: "white" });
  expect(currentMoves()).toEqual(["2. Nf3"]);
  expect(all(view).map(text)).toContain("2 / 2");
  expect(button("#12 · Cy vs ? · Open").props.disabled).toBe(false);
  expect(position.mock.calls).toHaveLength(asked);
  expect(position.mock.lastCall?.slice(0, 3)).toEqual(["rapid", 2, knight.fen]);
});

test("White sits below and Black above until the board is flipped, and the turn marker follows the position on the board", async () => {
  draw();
  await settle();
  expect(players()).toEqual([
    ["Black player", "Black"],
    ["White player", "White", "White to move"],
  ]);
  for (const move of ["e4", "e5", "Nf3"]) await press(`Play ${move}`);
  await press("Next page");
  await open(11, "Ada vs Ben", "Cup");
  expect(players()).toEqual([
    ["Black player", "Ben", "Black to move"],
    ["White player", "Ada"],
  ]);
  expect(button("Flip board").props["aria-pressed"]).toBe(false);

  await press("Flip board");
  expect(button("Flip board").props["aria-pressed"]).toBe(true);
  expect(board()).toEqual({ fen: knight.fen, bottomSide: "black" });
  expect(players()).toEqual([
    ["White player", "Ada"],
    ["Black player", "Ben", "Black to move"],
  ]);
  await press("Next move");
  expect(board()).toEqual({ fen: afterNc6, bottomSide: "black" });
  expect(players()).toEqual([
    ["White player", "Ada", "White to move"],
    ["Black player", "Ben"],
  ]);

  // The orientation stays while browsing, and an unrecorded name is not made up.
  await press("Next game");
  expect(board()).toEqual({ fen: lateKnight, bottomSide: "black" });
  expect(players()).toEqual([
    ["White player", "Cy"],
    ["Black player", "Black", "Black to move"],
  ]);
  await press("Back to matches");
  expect(board()).toEqual({ fen: knight.fen, bottomSide: "black" });
});

test("the keys step through the open game, the match is one press away, and a hidden view or a field keeps the keys", async () => {
  await secondPage();
  await open(11, "Ada vs Ben", "Cup");
  expect(disabled("Match")).toBe(true);

  expect(await key("ArrowLeft")).toBe(1);
  expect(board()?.fen).toBe(e5.fen);
  expect(currentMoves()).toEqual(["e5"]);
  expect(await key("Home")).toBe(1);
  expect(board()?.fen).toBe(start.fen);
  expect(currentMoves()).toEqual([]);
  expect(disabled("Previous move")).toBe(true);
  expect(await key("ArrowLeft")).toBe(0);
  expect(await key("End")).toBe(1);
  expect(board()?.fen).toBe(afterNc6);
  expect(currentMoves()).toEqual(["Nc6"]);
  expect(disabled("Next move")).toBe(true);

  await press("Go to match");
  expect(board()?.fen).toBe(knight.fen);
  expect(currentMoves()).toEqual(["2. Nf3"]);

  expect(await key("ArrowLeft", { target: new Element(true) })).toBe(0);
  expect(await key("ArrowLeft", { ctrlKey: true })).toBe(0);
  expect(await key("ArrowLeft", { isComposing: true })).toBe(0);
  expect(board()?.fen).toBe(knight.fen);

  // My analyses hides the references. Their keys rest until the player returns.
  await key("ArrowRight");
  visible = false;
  draw();
  expect(await key("ArrowLeft")).toBe(0);
  expect(await key("Home")).toBe(0);
  visible = true;
  draw();
  expect(board()).toEqual({ fen: afterNc6, bottomSide: "white" });
  expect(currentMoves()).toEqual(["Nc6"]);
  expect(all(view).map(text)).toContain("Ada – Ben");
  expect(await key("ArrowLeft")).toBe(1);
  expect(board()?.fen).toBe(knight.fen);
});

test("a game that answers after the player went back to the matches stays closed", async () => {
  await secondPage();
  await open(11, "Ada vs Ben", "Cup");
  let answer!: (found: Game) => void;
  game.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        answer = resolve;
      }),
  );
  await press("Next game");
  expect(gameList()?.props["aria-busy"]).toBe(true);
  expect(disabled("Previous game")).toBe(true);
  expect(disabled("Next game")).toBe(true);
  expect(board()?.fen).toBe(knight.fen);

  await press("Back to matches");
  expect(game.mock.lastCall?.[2]?.aborted).toBe(true);
  answer(cy);
  await settle();
  expect(listed()).toBeUndefined();
  expect(board()).toEqual({ fen: knight.fen, bottomSide: "white" });
  expect(button("#11 · Ada vs Ben · Cup").props.disabled).toBe(false);
  expect(all(view).map(text)).not.toContain("Opening…");
});

test("analyzing a game starts from the position on the board, also away from the match", async () => {
  await secondPage();
  await open(11, "Ada vs Ben", "Cup");
  await press("Previous move");
  expect(board()?.fen).toBe(e5.fen);
  await press("Analyze game");
  expect(analyze).toHaveBeenCalledExactlyOnceWith(ada, 2);

  await key("Home");
  expect(board()?.fen).toBe(start.fen);
  await press("Analyze game");
  expect(analyze).toHaveBeenLastCalledWith(ada, 0);
});

test("a game that cannot open says so beside the game on screen and leaves its controls working", async () => {
  await secondPage();
  await open(11, "Ada vs Ben", "Cup");
  game.mockRejectedValueOnce(new ApiError(404, "Game not found"));
  await press("Next game");
  expect(alerts()).toEqual(["Game not found"]);
  expect(listed()).toBe("Game 1 of 2");
  expect(board()?.fen).toBe(knight.fen);
  expect(all(view).map(text)).toContain("Ada – Ben");

  game.mockResolvedValueOnce({ ...cy, positions: cy.positions.slice(0, 5) });
  await press("Next game");
  expect(alerts()).toEqual([
    "The matching position is missing from this game.",
  ]);
  expect(listed()).toBe("Game 1 of 2");

  await press("Next game");
  expect(alerts()).toEqual([]);
  expect(listed()).toBe("Game 2 of 2");
  expect(all(view).map(text)).toContain("Cy – ?");
  await press("Analyze game");
  expect(analyze).toHaveBeenCalledExactlyOnceWith(cy, 5);
});
