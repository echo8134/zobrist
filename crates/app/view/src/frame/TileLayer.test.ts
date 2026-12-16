import { createElement, type EffectCallback, use, useRef } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { StartFaceTasks } from "../component";
import { copyTiles, useTiles } from "./TileLayer";

// Server rendering has no ResizeObserver. Supply the measured page and commit the layout.
vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  return {
    ...react,
    useState: (initial = { width: 980, height: 720, gap: 6 }) =>
      react.useState(initial),
    useLayoutEffect: (effect: EffectCallback) => effect(),
  };
});

vi.stubGlobal("matchMedia", () => ({ matches: true }));

function Engine() {
  return use(StartFaceTasks) ? "Start requested" : "Idle engine";
}

function render(identity: object, compare: boolean, ...actions: string[]) {
  function Board() {
    const tiles = useTiles(vi.fn(), identity, compare, vi.fn());
    const step = useRef(0);
    const action = actions[step.current++];
    if (action === "Close comparison") tiles.databases.closeComparison?.();
    else if (action) {
      const entry = [...tiles.view, ...tiles.layout].find(
        (item) => "run" in item && item.name === action,
      );
      if (!entry || !("run" in entry) || entry.disabled)
        throw new Error(`Missing action: ${action}`);
      entry.run();
    }
    return tiles.layer(
      { Engine: { content: createElement(Engine), controls: [] } },
      false,
    );
  }
  return renderToStaticMarkup(createElement(Board));
}

test("a fresh board starts with only Board and Notation and stays independent of a copy", () => {
  const board = {};
  const initial = render(board, false);
  expect(initial).toContain('aria-label="Board"');
  expect(initial).toContain('aria-label="Notation"');
  expect(initial).not.toContain('aria-label="Engine"');
  expect(initial).not.toContain('aria-label="Database"');
  expect(render(board, false, "Comments", "Notation")).not.toContain(
    'aria-label="Notation"',
  );
  const copy = {};
  copyTiles(board, copy, vi.fn());
  expect(render(copy, false)).toContain('aria-label="Comments"');
  expect(render(copy, false, "Comments", "Notation")).toContain(
    'aria-label="Notation"',
  );
  expect(render(board, false)).toContain('aria-label="Comments"');
  expect(render(board, false)).not.toContain('aria-label="Notation"');
});

test("each tile can be moved by its own grip unless it stands alone", () => {
  const board = {};
  const withReferences = render(board, false, "Add database", "Add database");
  expect(withReferences).toContain('aria-label="Move Board"');
  expect(withReferences).toContain('aria-label="Move Database"');
  expect(withReferences).toContain('aria-label="Move Database 2"');
  expect(render({}, false, "Notation")).not.toContain(
    'aria-label="Move Board"',
  );
});

test("a split opens a comparison once and respects a manually closed comparison on return", () => {
  const board = {};
  expect(render(board, true)).toContain('aria-label="Database"');
  expect(render(board, true, "Close comparison")).not.toContain(
    'aria-label="Database"',
  );
  expect(render(board, true)).not.toContain('aria-label="Database"');
  expect(render(board, true, "Compare below board")).toContain(
    'aria-label="Database"',
  );
});

test("returning to a split or arranging existing tiles does not restart a search", () => {
  const board = {};
  render(board, true);
  expect(render(board, true, "Engine")).toContain("Start requested");
  expect(render(board, true, "Arrange automatically")).toContain("Idle engine");
  expect(render(board, true, "Compare below board")).toContain("Idle engine");
});

test("a new board inherits the engine tile without starting another search", () => {
  const board = {};
  const copy = {};
  expect(render(board, false, "Engine")).toContain("Start requested");
  copyTiles(board, copy, vi.fn());
  expect(render(copy, false)).toContain("Idle engine");
});
