import {
  Children,
  createElement,
  type EffectCallback,
  isValidElement,
  useState,
} from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { Frame } from "./Frame";

const dropped = vi.hoisted(() => vi.fn());
const effects = vi.hoisted(() => [] as EffectCallback[]);
vi.mock("../components/list", () => ({
  components: [{ name: "Files", page: {}, hears: { pathsDropped: dropped } }],
}));
vi.mock("../board/BoardPage", () => ({}));
vi.mock("./PageArea", () => ({ PageArea: () => null }));
vi.mock("./TileLayer", () => ({}));
vi.mock("./tiles", () => ({ faces: [] }));
vi.mock("../ipc", () => ({
  ask: async () => ({ type: "RestoreBoards", boards: [], selected: null }),
}));
vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  return {
    ...react,
    useState: vi.fn(react.useState),
    useLayoutEffect: (effect: EffectCallback) => effects.push(effect),
  };
});

test("only background presses on game rows bypass pane activation and editor blur", () => {
  const list = { path: "round.pgn", title: "Round", page: "Files" };
  vi.mocked(useState).mockReturnValueOnce([
    {
      tabs: [{ game: 1, picture: { tags: [] } }],
      shownTab: 1,
      documents: [list],
      split: [1, list.path],
    },
    vi.fn(),
  ]);
  class Cell {
    constructor(
      readonly table: string,
      readonly control?: string,
    ) {}
    closest(selector: string) {
      if (selector === "button")
        return this.control
          ? {
              hasAttribute: (name: string) =>
                name === "data-open-game" && this.control === "Open game 1",
            }
          : null;
      return selector === "[data-game-line]" && this.table !== "Moves played"
        ? this
        : null;
    }
    getAttribute(name: string) {
      if (name !== "data-game-line") return null;
      return this.table === "Collection games" ? "select" : "open";
    }
  }
  vi.stubGlobal("Element", Cell);
  function Split() {
    const surface = Children.toArray(Frame().props.children).at(-1);
    type Surface = { onPointerDownCapture?: (event: Event) => void };
    if (!isValidElement<Surface>(surface)) throw new Error("Missing split");
    const press = (
      target: Cell,
      button: number,
      ctrlKey = false,
      metaKey = false,
    ) => {
      const event = new Event("pointerdown", { cancelable: true });
      Object.defineProperty(event, "target", { value: target });
      surface.props.onPointerDownCapture?.(
        Object.assign(event, { button, ctrlKey, metaKey }),
      );
      return [event.cancelBubble, event.defaultPrevented];
    };
    const pgn = new Cell("PGN games");
    const database = new Cell("Collection games");
    expect(press(pgn, 1)).toEqual([true, true]);
    expect(press(database, 1)).toEqual([true, true]);
    expect(press(pgn, 0)).toEqual([false, false]);
    expect(press(database, 0, true)).toEqual([false, false]);
    expect(press(pgn, 0, true)).toEqual([true, true]);
    expect(press(pgn, 0, false, true)).toEqual([true, true]);
    expect(press(new Cell("PGN games", "Open game 1"), 0, true)).toEqual([
      true,
      true,
    ]);
    expect(press(new Cell("PGN games", "Delete game 1"), 0, true)).toEqual([
      false,
      false,
    ]);
    expect(press(new Cell("Moves played"), 1)).toEqual([false, false]);
    return null;
  }
  try {
    renderToStaticMarkup(createElement(Split));
  } finally {
    effects.length = 0;
    vi.unstubAllGlobals();
  }
});

test("native drops leave an active import dialog in place", async () => {
  const events = new EventTarget();
  let open = true;
  vi.stubGlobal("window", events);
  vi.stubGlobal("HTMLElement", class {});
  vi.stubGlobal("document", {
    body: { inert: false },
    querySelector: (selector: string) =>
      open && selector === "dialog[open][data-block-file-drop]" ? {} : null,
  });
  const detail = { paths: ["round.pgn"] };
  const send = async () => {
    events.dispatchEvent(new CustomEvent("zobrist-file-drop", { detail }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  try {
    renderToStaticMarkup(createElement(Frame));
    const cleanup = effects.map((effect) => effect());
    await send();
    expect(dropped).not.toHaveBeenCalled();
    open = false;
    await send();
    expect(dropped).toHaveBeenCalledExactlyOnceWith(detail, expect.any(Object));
    const stillHere = dropped.mock.calls[0]?.[1].followSelection();
    expect(stillHere()).toBe(true);
    open = true;
    expect(stillHere()).toBe(false);
    for (const dispose of cleanup) dispose?.();
  } finally {
    vi.unstubAllGlobals();
  }
});
