import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { EnginePanel } from "./EnginePanel";

const run = vi.hoisted(() => vi.fn());
vi.mock("./engine", () => ({ runEngine: run }));

test("the panel names the engine and waits for the player to start it", () => {
  const panel = renderToStaticMarkup(
    createElement(EnginePanel, { pgn: "*", place: [] }),
  );
  expect(panel).toContain("Stockfish 19 lite</h2>");
  expect(panel).toContain('aria-label="Start engine"');
  expect(panel).toContain('href="/assets/stockfish-license.txt"');
  expect(run).not.toHaveBeenCalled();
});
