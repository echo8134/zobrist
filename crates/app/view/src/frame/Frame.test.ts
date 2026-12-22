import {
  Children,
  createElement,
  type EffectCallback,
  isValidElement,
  useState,
} from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import type { Tab } from "../board/tabs";
import { Frame } from "./Frame";
import { hasUnappliedInput } from "./PaneChanges";
import { ApplicationMenus, TopBar } from "./TopBar";

test("unapplied changes belong to their board even if the last saved picture is clean", () => {
  const tab = { picture: { fen: "original", unsaved: false } } as Tab;
  expect(hasUnappliedInput(tab)).toBe(false);
  expect(
    hasUnappliedInput({ ...tab, panel: { type: "paste", text: "1. e4" } }),
  ).toBe(true);
  expect(hasUnappliedInput({ ...tab, pasteDraft: "1. d4" })).toBe(true);
  expect(
    hasUnappliedInput({
      ...tab,
      panel: {
        type: "setup",
        draft: { position: { fen: "changed" }, tool: null, raw: null },
      },
    } as Tab),
  ).toBe(true);
});

const dropped = vi.hoisted(() => vi.fn());
const hasDraft = vi.hoisted(() => vi.fn());
const ask = vi.hoisted(() => vi.fn());
const answersOnTheirWay = vi.hoisted(() => vi.fn());
const effects = vi.hoisted(() => [] as EffectCallback[]);
vi.mock("../components/list", () => ({
  components: [
    { name: "Files", page: {}, hears: { pathsDropped: dropped } },
    { name: "Notation", beside: { hasDraft } },
  ],
}));
vi.mock("../board/BoardPage", () => ({}));
vi.mock("./PageArea", () => ({ PageArea: () => null }));
vi.mock("./TileLayer", () => ({ copyTiles: vi.fn() }));
vi.mock("./tiles", () => ({ faces: [] }));
vi.mock("../ipc", () => ({
  ask: ask.mockResolvedValue({
    type: "RestoreBoards",
    boards: [],
    selected: null,
  }),
  prepareToClose: vi.fn(),
  finishRequests: vi.fn(),
  answersOnTheirWay,
}));
vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  return {
    ...react,
    useState: vi.fn(react.useState),
    useLayoutEffect: (effect: EffectCallback) => effects.push(effect),
  };
});

test("the first Files view can split without another tab and keeps its sidebar width", () => {
  for (const pair of [false, true]) {
    vi.mocked(useState).mockReturnValueOnce([
      {
        tabs: [],
        page: "Home",
        ...(pair && {
          shownPage: 1,
          pages: [
            { id: 1, page: "Home" },
            { id: 2, page: "Events" },
          ],
          pairs: [
            { left: { page: 1 }, right: { page: 2 }, share: 35, stacked: true },
          ],
        }),
      },
      vi.fn(),
    ]);
    function Window() {
      const children = Children.toArray(Frame().props.children);
      type Header = {
        splitAction: { disabled: boolean };
        iconBarOpen: boolean;
      };
      const header = children.find(
        (item) => isValidElement<Header>(item) && item.props.splitAction,
      );
      if (!isValidElement<Header>(header)) throw new Error("Missing tab strip");
      expect(header.props.splitAction.disabled).toBe(false);
      expect(header.props.iconBarOpen).toBe(true);
      if (pair) {
        const area = children.at(-1);
        if (!isValidElement<{ style: { gridTemplateRows: string } }>(area))
          throw new Error("Missing workspace");
        expect(area.props.style.gridTemplateRows).toContain("35fr");
        expect(area.props.style.gridTemplateRows).toContain("65fr");
      }
      return null;
    }
    try {
      renderToStaticMarkup(createElement(Window));
    } finally {
      effects.length = 0;
    }
  }
});

test("the application menus stand above the tab strip and share its commands", () => {
  vi.mocked(useState).mockReturnValueOnce([
    { tabs: [], page: "Home" },
    vi.fn(),
  ]);
  function Window() {
    const children = Children.toArray(Frame().props.children);
    type Commands = {
      onOpenTab: () => void;
      onToggleIconBar: () => void;
      iconBarOpen: boolean;
      splitAction: object;
    };
    const place = children.findIndex(
      (item) => isValidElement(item) && item.type === ApplicationMenus,
    );
    const menus = children[place];
    const strip = children[place + 1];
    if (!isValidElement<Commands>(menus) || !isValidElement<Commands>(strip))
      throw new Error("Missing menu row or tab strip");
    expect(strip.type).toBe(TopBar);
    expect(menus.props.onOpenTab).toBe(strip.props.onOpenTab);
    expect(menus.props.onToggleIconBar).toBe(strip.props.onToggleIconBar);
    expect(menus.props.iconBarOpen).toBe(strip.props.iconBarOpen);
    expect(menus.props.splitAction).toBe(strip.props.splitAction);
    return null;
  }
  try {
    renderToStaticMarkup(createElement(Window));
  } finally {
    effects.length = 0;
  }
});

test("File > Open… goes on in the Files pane with the focus, or in a Files page that stands alone", () => {
  const alone = { tabs: [], page: "Home" };
  const split = {
    ...alone,
    shownPage: 2,
    startPage: 1,
    pages: [
      { id: 1, page: "Home" },
      { id: 2, page: "Home" },
    ],
    pairs: [{ left: { page: 1 }, right: { page: 2 }, share: 50 }],
  };
  type FilesPage = { pane?: "left" | "right"; focused?: true };
  const cases: [object, FilesPage[], number[]][] = [
    [alone, [{}], [1]],
    [split, [{ pane: "left" }, { pane: "right", focused: true }], [0, 1]],
    [split, [{ pane: "left", focused: true }, { pane: "right" }], [1, 0]],
  ];
  for (const [shown, files, focused] of cases) {
    vi.mocked(useState).mockReturnValueOnce([shown, vi.fn()]);
    const controls = files.map(() => ({ focus: vi.fn() }));
    let openFiles = () => {};
    function Window() {
      const children = Children.toArray(Frame().props.children);
      const menus = children.find(
        (item) => isValidElement(item) && item.type === ApplicationMenus,
      );
      const area = children.at(-1);
      if (
        !isValidElement<{ onOpenFiles: () => void }>(menus) ||
        !isValidElement<{ ref: { current: unknown } }>(area)
      )
        throw new Error("Missing menu row or workspace");
      // Files pages in document order. Only a selector that names the focus passes an unfocused pane.
      area.props.ref.current = {
        querySelector: (selector: string) =>
          controls[
            files.findIndex(
              (page) =>
                !selector.includes("[data-focused]") ||
                page.focused ||
                !page.pane,
            )
          ],
      };
      openFiles = menus.props.onOpenFiles;
      return null;
    }
    try {
      renderToStaticMarkup(createElement(Window));
      openFiles();
    } finally {
      effects.length = 0;
    }
    expect(controls.map((control) => control.focus.mock.calls.length)).toEqual(
      focused,
    );
  }
});

test("only background presses on game rows bypass pane activation and editor blur", () => {
  const list = { path: "round.pgn", title: "Round", page: "Files" };
  vi.mocked(useState).mockReturnValueOnce([
    {
      tabs: [{ game: 1, picture: { tags: [] } }],
      shownTab: 1,
      documents: [list],
      pairs: [
        { left: { board: 1 }, right: { document: list.path }, share: 50 },
      ],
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

test.each([true, false])(
  "quitting waits for a comment on a hidden board and protects its draft (accepted: %s)",
  async (accepted) => {
    const events = new EventTarget();
    vi.stubGlobal("window", events);
    vi.stubGlobal("HTMLElement", class {});
    vi.stubGlobal("document", { body: { inert: false } });
    ask.mockClear().mockResolvedValueOnce({
      type: "RestoreBoards",
      boards: [
        { game: 4, picture: { tags: [] } },
        { game: 7, picture: { tags: [] } },
      ],
      selected: 4,
    });
    const close = async () => {
      events.dispatchEvent(new Event("zobrist-close-requested"));
      await new Promise((resolve) => setTimeout(resolve, 0));
    };
    try {
      renderToStaticMarkup(createElement(Frame));
      const cleanup = effects.map((effect) => effect());
      hasDraft.mockReturnValueOnce(false).mockReturnValue(true);
      let finish = () => {};
      answersOnTheirWay.mockClear().mockReturnValueOnce(
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
      );
      await close();
      expect(answersOnTheirWay.mock.calls).toEqual([[7]]);
      expect(ask.mock.calls).toEqual([[{ type: "RestoreBoards" }]]);
      expect(document.body.inert).toBe(true);
      hasDraft.mockReturnValue(!accepted);
      finish();
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (!accepted) {
        expect(ask.mock.calls).toEqual([[{ type: "RestoreBoards" }]]);
        expect(document.body.inert).toBe(false);
        hasDraft.mockReturnValue(false);
        await close();
      }
      expect(ask).toHaveBeenLastCalledWith({
        type: "QuitWithBoards",
        boards: [4, 7],
        selected: 4,
      });
      for (const dispose of cleanup) dispose?.();
    } finally {
      effects.length = 0;
      vi.unstubAllGlobals();
    }
  },
);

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
