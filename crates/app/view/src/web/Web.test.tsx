import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { Analyses, afterConflict, hasChanges } from "./Analyses";
import { client } from "./api";
import { Results } from "./References";

const current = { id: "cup", title: "Cup", version: 3, pgn: "1. e4 *" };

test("a game copy or a change to either field needs protection until saved", () => {
  expect(hasChanges()).toBe(false);
  expect(hasChanges({ title: "Cup", pgn: "1. e4 *" })).toBe(true);
  expect(hasChanges({ current, title: "Cup", pgn: "1. e4 *" })).toBe(false);
  expect(hasChanges({ current, title: "Open", pgn: "1. e4 *" })).toBe(true);
  expect(hasChanges({ current, title: "Cup", pgn: "1. d4 *" })).toBe(true);
});

test("a conflict keeps the draft on screen without offering another stale update", () => {
  const view = renderToStaticMarkup(
    <Analyses
      api={client("test-code")}
      editor={afterConflict({ current, title: "New title", pgn: "1. d4 *" })}
      edit={vi.fn()}
      saving={false}
      setSaving={vi.fn()}
    />,
  );
  expect(view).toContain('value="New title"');
  expect(view).toContain("1. d4 *");
  expect(view).not.toContain("1. e4 *");
  expect(view).toContain("Save a copy");
  expect(view).toContain("Reload latest");
  expect(view).not.toContain("Save analysis");
});

test("a short last page shows its original game and only pages back", () => {
  const view = renderToStaticMarkup(
    <Results
      matches={{
        fen: "8/8/8/4k3/8/6K1/8/8 w - - 0 42",
        moves: [],
        games: [
          {
            number: 537,
            white: "Ada",
            black: "Ben",
            result: "1/2-1/2",
            event: "Cup",
            year: null,
            ply: 82,
          },
        ],
        total: 101,
      }}
      page={2}
      goTo={vi.fn()}
      opening={false}
      open={vi.fn()}
      play={vi.fn()}
    />,
  );
  expect(view).toContain("All matching games end here.");
  expect(view).toContain("2 / 2");
  expect(view).toContain("#537 · Ada vs Ben · Cup");
  expect(view).toMatch(/aria-label="Next page"[^>]*disabled/);
  expect(view).not.toMatch(/aria-label="Previous page"[^>]*disabled/);
});

test("when a restore conflicts, Save a copy keeps the requested version unless it would lose unsaved edits", () => {
  const base = { id: "cup", version: 2, title: "Latest", pgn: "1. d4 *" };
  const previous = { id: "cup", version: 1, title: "Original", pgn: "1. e4 *" };
  const clean = afterConflict(
    { current: base, title: "Latest", pgn: "1. d4 *" },
    previous,
  );
  expect(clean.title).toBe("Original");
  expect(clean.pgn).toBe("1. e4 *");
  expect(clean.conflict).toContain("Version 1");
  expect(hasChanges(clean)).toBe(true);
  const dirty = afterConflict(
    { current: base, title: "My edits", pgn: "1. Nf3 *" },
    previous,
  );
  expect(dirty.title).toBe("My edits");
  expect(dirty.pgn).toBe("1. Nf3 *");
  expect(dirty.conflict).toContain("unsaved edits");
  expect(hasChanges(dirty)).toBe(true);
});
