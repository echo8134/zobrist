import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { GamePicture } from "../generated/GamePicture";
import { GroundBoard } from "./Board";
import { OwnBoard } from "./OwnBoard";
import { PromotionChooser } from "./PromotionChooser";
import { type MoveMarks, type SquareMark, SquareMarks } from "./SquareMarks";
import type { Move } from "./tabs";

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
  function useEffect(run: () => unknown, dependencies?: readonly unknown[]) {
    const kept = cell(() => undefined);
    const last = kept.value as
      | { dependencies: readonly unknown[] | undefined; stop: unknown }
      | undefined;
    if (
      last &&
      dependencies?.every((value, at) =>
        Object.is(value, last.dependencies?.[at]),
      )
    )
      return;
    hooks.due.push(() => {
      if (typeof last?.stop === "function") last.stop();
      kept.value = { dependencies, stop: run() };
    });
  }
  function useMemo(work: () => unknown, dependencies: readonly unknown[]) {
    const kept = cell(() => undefined);
    const last = kept.value as
      | { dependencies: readonly unknown[]; result: unknown }
      | undefined;
    if (
      last &&
      dependencies.every((value, at) => Object.is(value, last.dependencies[at]))
    )
      return last.result;
    const result = work();
    kept.value = { dependencies, result };
    return result;
  }
  return {
    ...(await original<typeof import("react")>()),
    useMemo,
    useCallback: (run: unknown, dependencies: readonly unknown[]) =>
      useMemo(() => run, dependencies),
    use: () => undefined,
    useRef: (current: unknown) => cell(() => ({ current })).value,
    useState(initial: unknown) {
      const kept = cell(() =>
        typeof initial === "function" ? initial() : initial,
      );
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
  onPointerDown?: (event: object) => void;
  onPointerMove?: (event: object) => void;
  onPointerLeave?: () => void;
  onContextMenu?: (event: object) => void;
  "data-square"?: string;
  "data-piece"?: string;
  "data-leaving"?: boolean;
  marks?: SquareMark[];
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
const drop = vi.fn();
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
  addEventListener(
    type: string,
    listener: Listener,
    options?: { signal?: AbortSignal },
  ) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
    options?.signal?.addEventListener("abort", () =>
      this.listeners.set(
        type,
        (this.listeners.get(type) ?? []).filter((one) => one !== listener),
      ),
    );
  }
  removeEventListener() {}
  querySelector() {
    return null;
  }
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
let own: boolean;
let shown: Part[];
let redraw: () => Part[];

function parts(node: ReactNode): Part[] {
  if (Array.isArray(node)) return node.flatMap(parts);
  if (!isValidElement<Part["props"]>(node)) return [];
  return [node, ...parts(node.props.children)];
}

/** Draws the board with the moves that wait for an answer, and returns what it shows. */
function show(picture: GamePicture, moves: Move[] = [], marks?: MoveMarks) {
  const ahead = { moves, drop };
  redraw = () => show(picture, moves, marks);
  for (let drawings = 0; drawings < 10; drawings++) {
    hooks.changed = false;
    hooks.next = 0;
    const drawn = parts(
      (own ? OwnBoard : GroundBoard)({
        picture,
        marks,
        bottomSide: "white",
        focused: true,
        inert: false,
        ahead,
        onFlip: nothing,
        onMove,
        onShapes: nothing,
      }),
    );
    for (const { props } of drawn) if (props.ref) props.ref.current = ground;
    for (const run of hooks.due.splice(0)) run();
    vi.advanceTimersByTime(500);
    shown = drawn;
    if (!hooks.changed) return drawn;
  }
  throw new Error("The board never comes to rest.");
}

const middleOf = (square: string) => ({
  clientX: ("abcdefgh".indexOf(square.charAt(0)) + 0.5) * 100,
  clientY: (8.5 - Number(square.charAt(1))) * 100,
});

/** Moves the mouse to a square, or off the board without one. */
function pointAt(square?: string) {
  if (own)
    for (const { props } of shown)
      if (square)
        props.onPointerMove?.({ ...middleOf(square), pointerType: "mouse" });
      else props.onPointerLeave?.();
  else if (square) ground.hear("mousemove", middleOf(square));
  else ground.hear("mouseleave", {});
  redraw();
}

function click(square: string) {
  const event = {
    button: 0,
    buttons: 1,
    ...middleOf(square),
    preventDefault: nothing,
  };
  if (own) {
    const pointer = { ...event, isPrimary: true, pointerId: 1 };
    for (const { props } of shown) props.onPointerDown?.(pointer);
    redraw();
    page.hear("pointerup", { ...pointer, buttons: 0 });
    redraw();
    return;
  }
  ground.all("CG-BOARD")[0]?.hear("mousedown", event);
  page.hear("mousedown", event);
  page.hear("mouseup", { ...event, buttons: 0 });
}

function play(from: string, to: string) {
  click(from);
  click(to);
}

const pieceOn = (square: string) =>
  own
    ? shown.find(
        ({ props }) =>
          props["data-square"] === square &&
          props["data-piece"] &&
          !props["data-leaving"],
      )?.props["data-piece"]
    : ground.all("PIECE").find(({ cgKey }) => cgKey === square)?.className;

beforeEach(() => {
  hooks.cells.length = 0;
  hooks.due.length = 0;
  onMove.mockReset();
  drop.mockReset();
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

const move = (
  from: string,
  to: string,
  promotion: Move["promotion"] = null,
) => ({
  from,
  to,
  promotion,
});
const e4 = move("e2", "e4");
const e5 = move("e7", "e5");

describe.each([
  ["the board from before", false],
  ["the board that Zobrist draws itself", true],
])("%s", (_, isOwn) => {
  beforeEach(() => {
    own = isOwn;
  });

  test("the board shows the moves without an answer and takes the next one", () => {
    show(start);
    play("e2", "e4");
    show(start, [e4]);
    play("e7", "e5");
    show(start, [e4, e5]);
    play("g1", "f3");
    expect(onMove.mock.calls).toEqual([[e4], [e5], [move("g1", "f3")]]);
    expect(pieceOn("e4")).toBe("white pawn");
    expect(pieceOn("e5")).toBe("black pawn");
    play("d7", "d5");
    expect(onMove).toHaveBeenCalledTimes(3);

    show(afterE4, [e5]);
    expect(pieceOn("e4")).toBe("white pawn");
    expect(pieceOn("e5")).toBe("black pawn");
    play("b1", "c3");
    expect(onMove).toHaveBeenLastCalledWith(move("b1", "c3"));
  });

  test("a piece shows its repertoire moves under the pointer and all marks while held", () => {
    const marks: MoveMarks = {
      repertoire: [{ from: "e7", to: "e5" }],
      graded: [
        { from: "e7", to: "e5", grade: "Best" },
        { from: "e7", to: "e6", grade: "Good" },
        { from: "d7", to: "d5", grade: "Dubious" },
      ],
      rateRepertoire: false,
    };
    const marked = () =>
      shown.find(({ type }) => type === SquareMarks)?.props.marks;
    show(afterE4, [], marks);
    expect(marked()).toEqual([]);
    pointAt("e7");
    expect(marked()).toEqual([
      { square: "e5", grade: undefined, repertoire: true },
    ]);
    pointAt("d7");
    expect(marked()).toEqual([]);
    pointAt("e7");
    pointAt();
    expect(marked()).toEqual([]);
    click("e7");
    show(afterE4, [], marks);
    expect(marked()).toEqual([
      { square: "e5", grade: undefined, repertoire: true },
      { square: "e6", grade: "Good", repertoire: false },
    ]);
    click("e5");
    show(afterE4, [e5], marks);
    expect(marked()).toEqual([]);
  });

  test("a right click on a board without a menu keeps the menu of the browser away", () => {
    show(start);
    const preventDefault = vi.fn();
    const event = {
      button: 2,
      ...middleOf("e2"),
      preventDefault,
      stopPropagation: nothing,
    };
    if (own) for (const { props } of shown) props.onContextMenu?.(event);
    else ground.all("CG-BOARD")[0]?.hear("contextmenu", event);
    expect(preventDefault).toHaveBeenCalled();
  });

  test("moves that are dropped go back on the board", () => {
    show(start);
    play("e2", "e4");
    show(start, [e4, e5]);
    show(afterE4);
    expect(pieceOn("e4")).toBe("white pawn");
    expect(pieceOn("e5")).toBeUndefined();
    expect(pieceOn("e7")).toBe("black pawn");
    play("e7", "e6");
    expect(onMove).toHaveBeenLastCalledWith(move("e7", "e6"));
  });

  test("a refused move goes back on the board with the moves after it", () => {
    show(start);
    play("e2", "e4");
    show(start, [e4, e5]);
    show({ ...start });
    expect(pieceOn("e2")).toBe("white pawn");
    expect(pieceOn("e4")).toBeUndefined();
    expect(pieceOn("e7")).toBe("black pawn");
    play("e2", "e4");
    expect(onMove.mock.calls).toEqual([[e4], [e4]]);
  });

  test("a piece that a waiting move brought to its square stays chosen when an answer arrives", () => {
    const knight = move("g1", "f3");
    show(start, [e4, e5, knight, move("b8", "c6")]);
    click("f3");
    show(afterE4, [e5, knight, move("b8", "c6")]);
    click("g5");
    expect(onMove.mock.calls).toEqual([[move("f3", "g5")]]);
  });

  test("before the answer a click on another piece of the same side chooses that piece", () => {
    show(start, [e4]);
    click("f8");
    click("e7");
    click("e5");
    expect(onMove.mock.calls).toEqual([[e5]]);
  });

  test("castling before the answer moves the rook too", () => {
    show(
      { ...start, turn: "black", fen: "4k3/8/8/8/8/8/8/4K2R" } as GamePicture,
      [move("e8", "e7"), move("e1", "g1")],
    );
    expect(pieceOn("g1")).toBe("white king");
    expect(pieceOn("f1")).toBe("white rook");
    expect(pieceOn("h1")).toBeUndefined();
  });

  test("a promotion ahead asks for its piece after the answer and then shows it", () => {
    const promoting = {
      ...start,
      fen: "8/P3k3/8/8/8/8/8/4K3",
      legalMoves: [{ from: "a7", to: "a8", promotion: true }],
    } as GamePicture;
    const chooser = (drawn: Part[]) =>
      drawn.find(({ type }) => type === PromotionChooser)?.props as
        | Parameters<typeof PromotionChooser>[0]
        | undefined;
    const asked = chooser(
      show(promoting, [move("a7", "a8"), move("e7", "e6")]),
    );
    expect(asked?.targetSquare).toBe("a8");
    asked?.onCancel();
    expect(drop).toHaveBeenCalledOnce();
    expect(onMove).not.toHaveBeenCalled();
    asked?.onChoose("queen");
    expect(onMove.mock.calls).toEqual([[move("a7", "a8", "queen")]]);
    const chosen = [move("a7", "a8", "queen"), move("e7", "e6")];
    expect(chooser(show(promoting, chosen))).toBeUndefined();
    expect(pieceOn("a8")).toBe("white queen");
    expect(pieceOn("e6")).toBe("black king");
  });
});

// The tap that brings the pawn to the last row ends on the choice that opened under the finger.
test("a tap on the last row asks for the piece and chooses none itself", () => {
  own = true;
  show({
    ...start,
    fen: "8/P3k3/8/8/8/8/8/4K3",
    legalMoves: [{ from: "a7", to: "a8", promotion: true }],
  } as GamePicture);
  click("a7");
  const square = new PageElement();
  const finger = {
    button: 0,
    ...middleOf("a8"),
    isPrimary: true,
    pointerId: 2,
    pointerType: "touch",
    target: square,
  };
  for (const { props } of shown) props.onPointerDown?.(finger);
  expect(redraw().some(({ type }) => type === PromotionChooser)).toBe(true);
  const preventDefault = vi.fn();
  square.hear("touchend", { preventDefault });
  expect(preventDefault).toHaveBeenCalled();
});
