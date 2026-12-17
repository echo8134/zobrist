import type { EffectCallback } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, test, vi } from "vitest";
import { FaceIdentity, type Game } from "../../component";
import { DatabasePane } from "./DatabasePane";
import { positionSearch } from "./positionSearch";

const ask = vi.hoisted(() => vi.fn());
vi.mock("../../ipc", () => ({ ask, errorText: String }));
vi.mock("./DatabasesPage", () => ({
  useDatabases: () => ({
    versions: new Map(),
    entries: ["Mega.zobrist", "Corr.zobrist", "Club.zobrist"].map((path) => ({
      name: path,
      path,
    })),
  }),
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useSyncExternalStore: (_: unknown, current: () => unknown) => current(),
  useEffect: (run: EffectCallback) => run(),
}));

beforeEach(() => {
  ask.mockReset().mockResolvedValue({
    answer: { type: "Matches", total: 0, moves: [], rows: [] },
  });
});

function render(face: object, revision = 3) {
  return renderToStaticMarkup(
    <FaceIdentity value={face}>
      <DatabasePane
        app={{ openOnBoard: vi.fn(), tell: vi.fn() }}
        game={{
          id: 7,
          picture: { revision, place: [0] } as Game["picture"],
          edit: vi.fn(),
          draw: vi.fn(),
        }}
      />
    </FaceIdentity>,
  );
}

test("Single offers a way back only after leaving a comparison and uses the source's own years", async () => {
  expect(render({})).toContain('aria-label="Compare databases in this tile"');
  const face = {};
  const view = positionSearch(face);
  view.compare(["Mega.zobrist", "Corr.zobrist"]);
  view.select("Corr.zobrist");
  view.filterYears({ since: 2020, until: 2024 });
  view.compare(undefined);

  const single = render(face);
  await Promise.resolve();
  expect(ask).toHaveBeenLastCalledWith({
    type: "SearchDatabasePosition",
    game: 7,
    revision: 3,
    path: "Corr.zobrist",
    since: 2020,
    until: 2024,
    san: null,
    page: 1,
  });
  expect(single).toContain('aria-label="Back to comparison"');
  expect(single).not.toContain('aria-label="Compare databases in this tile"');
});

test("a move filters its own source in Single and the original column on return", async () => {
  const face = {};
  const view = positionSearch(face);
  view.compare(["Mega.zobrist", "Corr.zobrist"]);
  view.filterYears({ since: 2020, until: 2024 }, ["Corr.zobrist"]);
  view.filterMove({ game: 7, revision: 3, path: "Corr.zobrist", san: "d4" });
  view.compare(undefined);

  const single = render(face);
  await vi.waitFor(() =>
    expect(ask).toHaveBeenLastCalledWith({
      type: "SearchDatabasePosition",
      game: 7,
      revision: 3,
      path: "Corr.zobrist",
      since: 2020,
      until: 2024,
      san: "d4",
      page: 1,
    }),
  );
  expect(single).toContain('aria-label="Games" aria-pressed="true"');

  view.select("Mega.zobrist");
  render(face);
  await vi.waitFor(() =>
    expect(ask).toHaveBeenLastCalledWith({
      type: "SearchDatabasePosition",
      game: 7,
      revision: 3,
      path: "Mega.zobrist",
      san: null,
      page: 1,
    }),
  );

  view.compare(view.previousComparison());
  const comparison = render(face);
  await vi.waitFor(() =>
    expect(ask).toHaveBeenLastCalledWith({
      type: "CompareDatabasePosition",
      game: 7,
      revision: 3,
      paths: ["Mega.zobrist", "Corr.zobrist"],
      sourceYears: {
        "Mega.zobrist": {},
        "Corr.zobrist": { since: 2020, until: 2024 },
      },
      source: "Corr.zobrist",
      san: "d4",
      page: 1,
    }),
  );
  expect(comparison).toContain("Corr · d4");
});

test("returning after a collection disappears drops its move from the query", async () => {
  const face = {};
  const view = positionSearch(face);
  view.compare(["Mega.zobrist", "Removed.zobrist"]);
  view.filterMove({ game: 7, revision: 3, path: "Removed.zobrist", san: "d4" });
  view.compare(undefined);
  view.select("Club.zobrist");
  const single = render(face);
  expect(single).toContain('aria-label="Back to comparison"');
  expect(single).toContain('aria-label="Compare databases in this tile"');

  view.compare(view.previousComparison());
  render(face);
  await vi.waitFor(() =>
    expect(ask).toHaveBeenLastCalledWith({
      type: "CompareDatabasePosition",
      game: 7,
      revision: 3,
      paths: ["Mega.zobrist"],
      source: null,
      san: null,
      page: 1,
    }),
  );
});
