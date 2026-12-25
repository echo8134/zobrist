import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { GamePicture } from "../generated/GamePicture";
import { Board } from "./Board";
import { PromotionChooser } from "./PromotionChooser";

// Tests run without a browser. The hooks keep their state between the calls of the view.
const hooks = vi.hoisted(() => ({
  cells: [] as { value: unknown }[],
  next: 0,
  due: [] as (() => void)[],
  changed: false,
}));
vi.mock("react", async (original) => {
  function cell(first: () => unknown) {
    const index = hooks.next++;
    const kept = hooks.cells[index] ?? { value: first() };
    hooks.cells[index] = kept;
    return kept;
  }
  function useEffect(run: () => unknown, dependencies: readonly unknown[]) {
    const kept = cell(() => undefined);
    const last = kept.value as readonly unknown[] | undefined;
    if (last && dependencies.every((value, at) => Object.is(value, last[at])))
      return;
    kept.value = dependencies;
    hooks.due.push(run);
  }
  return {
    ...(await original<typeof import("react")>()),
    use: () => undefined,
    useRef: (current: unknown) => cell(() => ({ current })).value,
    useState(initial: unknown) {
      const kept = cell(() => initial);
      const set = (next: unknown) => {
        const value = typeof next === "function" ? next(kept.value) : next;
        if (Object.is(value, kept.value)) return;
        kept.value = value;
        hooks.changed = true;
      };
      return [kept.value, set];
    },
    useEffect,
    useLayoutEffect: useEffect,
  };
});

type Part = ReactElement<{
  children?: ReactNode;
  ref?: { current: unknown };
}>;

const start = {
  revision: 0,
  fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR",
  turn: "white",
  inCheck: false,
  legalMoves: [{ from: "e2", to: "e4", promotion: false }],
  lastMove: null,
  squares: [],
  arrows: [],
} as unknown as GamePicture;
const afterE4 = {
  ...start,
  revision: 1,
  fen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR",
  turn: "black",
  legalMoves: [
    { from: "e7", to: "e5", promotion: false },
    { from: "e7", to: "e6", promotion: false },
  ],
  lastMove: { from: "e2", to: "e4" },
} as unknown as GamePicture;

const onMove = vi.fn();
const nothing = () => {};

type Listener = (event: object) => void;

/** As much of a page element as the board component needs to draw and to hear the mouse. */
class PageElement {
  className = "";
  cgKey = "";
  style: { display?: string } = {};
  classList = { add: nothing, remove: nothing, toggle: nothing };
  children: PageElement[] = [];
  parent: PageElement | undefined;
  listeners = new Map<string, Listener[]>();
  constructor(readonly tagName = "") {}
  get firstChild() {
    return this.children[0];
  }
  get nextSibling() {
    const siblings = this.parent?.children ?? [];
    return siblings[siblings.indexOf(this) + 1];
  }
  appendChild(child: PageElement) {
    this.insertBefore(child);
  }
  insertBefore(child: PageElement, next?: PageElement | null) {
    child.parent = this;
    const at = next ? this.children.indexOf(next) : this.children.length;
    this.children.splice(at, 0, child);
  }
  removeChild(child: PageElement) {
    this.children.splice(this.children.indexOf(child), 1);
  }
  setAttribute() {}
  getBoundingClientRect() {
    return { left: 0, top: 0, width: 800, height: 800 };
  }
  addEventListener(type: string, listener: Listener) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  removeEventListener() {}
  hear(type: string, event: object) {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
  all(tagName: string): PageElement[] {
    return this.children.flatMap((child) => [
      ...(child.tagName === tagName ? [child] : []),
      ...child.all(tagName),
    ]);
  }
}
let page: PageElement;
let ground: PageElement;

function parts(node: ReactNode): Part[] {
  if (Array.isArray(node)) return node.flatMap(parts);
  if (!isValidElement<Part["props"]>(node)) return [];
  return [node, ...parts(node.props.children)];
}

/** Draws the board of a game whose answers can take a while, and returns what it shows. */
function show(picture: GamePicture) {
  for (let drawings = 0; drawings < 10; drawings++) {
    hooks.changed = false;
    hooks.next = 0;
    const drawn = parts(
      Board({
        picture,
        repertoire: undefined,
        bottomSide: "white",
        focused: true,
        inert: false,
        keepsNextMove: true,
        onFlip: nothing,
        onMove,
        onShapes: nothing,
      }),
    );
    for (const { props } of drawn) if (props.ref) props.ref.current = ground;
    for (const run of hooks.due.splice(0)) run();
    vi.advanceTimersByTime(500);
    if (!hooks.changed) return drawn;
  }
  throw new Error("The board never comes to rest.");
}

function click(square: string) {
  const event = {
    button: 0,
    buttons: 1,
    clientX: ("abcdefgh".indexOf(square.charAt(0)) + 0.5) * 100,
    clientY: (8.5 - Number(square.charAt(1))) * 100,
    preventDefault: nothing,
  };
  ground.all("CG-BOARD")[0]?.hear("mousedown", event);
  page.hear("mouseup", { ...event, buttons: 0 });
  vi.advanceTimersByTime(500);
}

function play(from: string, to: string) {
  click(from);
  click(to);
}

/** The squares of the reply that waits for the answer. */
const waiting = () =>
  ground
    .all("SQUARE")
    .filter(
      ({ className, style }) =>
        className.includes("current-premove") && style.display !== "none",
    )
    .map(({ cgKey }) => cgKey)
    .sort();
const pieceOn = (square: string) =>
  ground.all("PIECE").find(({ cgKey }) => cgKey === square)?.className;

beforeEach(() => {
  hooks.cells.length = 0;
  hooks.due.length = 0;
  onMove.mockReset();
  vi.useFakeTimers();
  page = new PageElement();
  ground = new PageElement();
  vi.stubGlobal("window", page);
  vi.stubGlobal(
    "document",
    Object.assign(page, {
      body: page,
      createElement: (tagName: string) =>
        new PageElement(tagName.toUpperCase()),
      createElementNS: (_: string, tagName: string) => new PageElement(tagName),
    }),
  );
  vi.stubGlobal("matchMedia", () => page);
  vi.stubGlobal("requestAnimationFrame", (draw: () => void) =>
    setTimeout(draw, 16),
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const e4 = { from: "e2", to: "e4", promotion: null };

test("a reply played before the answer waits for it and is then played", () => {
  show(start);
  play("e2", "e4");
  play("e7", "e5");
  expect(onMove.mock.calls).toEqual([[e4]]);
  expect(waiting()).toEqual(["e5", "e7"]);
  show(afterE4);
  expect(onMove.mock.calls).toEqual([
    [e4],
    [{ from: "e7", to: "e5", promotion: null }],
  ]);
  expect(waiting()).toEqual([]);
  expect(pieceOn("e5")).toBe("black pawn");
});

test("a waiting reply that is not legal after the answer loses its mark", () => {
  show(start);
  play("e2", "e4");
  play("e8", "d8");
  expect(waiting()).toEqual(["d8", "e8"]);
  show(afterE4);
  expect(waiting()).toEqual([]);
  expect(pieceOn("e8")).toBe("black king");
  expect(onMove.mock.calls).toEqual([[e4]]);
});

test("a refused move takes the waiting reply with it", () => {
  show(start);
  play("e2", "e4");
  play("e7", "e5");
  expect(waiting()).toEqual(["e5", "e7"]);
  show({ ...start });
  expect(waiting()).toEqual([]);
  expect(pieceOn("e2")).toBe("white pawn");
  expect(onMove.mock.calls).toEqual([[e4]]);
});

test("a waiting promotion asks for its piece after the answer", () => {
  const kingToMove = {
    ...start,
    fen: "4k3/P7/8/8/8/8/8/4K3",
    turn: "black",
    legalMoves: [{ from: "e8", to: "e7", promotion: false }],
  } as GamePicture;
  show(kingToMove);
  play("e8", "e7");
  play("a7", "a8");
  const drawn = show({
    ...kingToMove,
    revision: 1,
    fen: "8/P3k3/8/8/8/8/8/4K3",
    turn: "white",
    legalMoves: [{ from: "a7", to: "a8", promotion: true }],
  });
  expect(drawn.filter(({ type }) => type === PromotionChooser)).toHaveLength(1);
  expect(onMove).toHaveBeenCalledTimes(1);
});
