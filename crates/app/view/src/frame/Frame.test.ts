import { createElement, type EffectCallback } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { Frame } from "./Frame";

const dropped = vi.hoisted(() => vi.fn());
const effects = vi.hoisted(() => [] as EffectCallback[]);
vi.mock("../components/list", () => ({
  components: [{ name: "Files", page: {}, hears: { pathsDropped: dropped } }],
}));
vi.mock("../board/BoardPage", () => ({}));
vi.mock("./PageArea", () => ({}));
vi.mock("./TileLayer", () => ({}));
vi.mock("./tiles", () => ({ faces: [] }));
vi.mock("../ipc", () => ({
  ask: async () => ({ type: "RestoreBoards", boards: [], selected: null }),
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useLayoutEffect: (effect: EffectCallback) => effects.push(effect),
}));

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
