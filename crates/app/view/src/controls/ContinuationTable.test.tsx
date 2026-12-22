import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { ContinuationTable } from "./ContinuationTable";

test("the score table separates playing a move from looking up its games", () => {
  const view = renderToStaticMarkup(
    <ContinuationTable
      moves={[
        {
          san: "e4",
          games: 12,
          whiteScore: "75%",
          draws: "50%",
          play: vi.fn(),
        },
        { san: "d4", games: 3, whiteScore: null, draws: null, play: null },
      ]}
      showGames={vi.fn()}
    />,
  );
  expect(view).toContain("15 games with a next move");
  expect(view).toContain("2 moves");
  expect(view).toContain('aria-label="White score"');
  expect(view).toContain('title="80.0% of games with a next move"');
  expect(view).toContain("width:80%");
  expect(view).toContain("<td>75%</td><td>50%</td>");
  expect(view).toContain("<td>–</td><td>–</td>");
  expect(view).toMatch(/aria-label="Play d4"[^>]*disabled/);
  expect(view).toMatch(/aria-label="Games after d4"[^>]*>/);
  expect(view).not.toMatch(/aria-label="Games after d4"[^>]*disabled/);
});
