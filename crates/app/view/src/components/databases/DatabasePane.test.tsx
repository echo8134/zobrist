import type { EffectCallback } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, test, vi } from "vitest";
import { FaceIdentity, type Game } from "../../component";
import { DatabasePane, RepertoireHints } from "./DatabasePane";
import { positionSearch } from "./positionSearch";

const ask = vi.hoisted(() => vi.fn());
const layouts = vi.hoisted(() => [] as EffectCallback[]);
vi.mock("../../ipc", () => ({ ask, errorText: String }));
vi.mock("./DatabasesPage", () => ({
  useDatabases: () => ({
    versions: new Map(),
    cards: {
      "Mega.zobrist": { role: "Reference" },
      "Corr.zobrist": { role: "BlackRepertoire" },
      "Club.zobrist": { role: "WhiteRepertoire" },
      "Removed.zobrist": { role: "WhiteRepertoire" },
    },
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
  useLayoutEffect: (run: EffectCallback) => layouts.push(run),
}));

beforeEach(() => {
  layouts.length = 0;
  ask.mockReset().mockResolvedValue({
    answer: { type: "Matches", total: 0, moves: [], rows: [] },
  });
});

test("hints query registered sources for the moving side and ignore old answers", async () => {
  const onMoves = vi.fn();
  function show(turn: "white" | "black", revision: number) {
    renderToStaticMarkup(
      <RepertoireHints
        game={{
          id: 7,
          picture: { revision, turn } as Game["picture"],
          edit: vi.fn(),
          draw: vi.fn(),
        }}
        onMoves={onMoves}
      />,
    );
    return layouts.pop()?.();
  }
  let finish = (_: unknown) => {};
  const pending = new Promise((resolve) => {
    finish = resolve;
  });
  ask.mockReturnValueOnce(pending).mockResolvedValueOnce({
    type: "RepertoireMoves",
    moves: [{ from: "c7", to: "c5" }],
    unavailable: true,
  });
  const leave = show("white", 3);
  await Promise.resolve();
  expect(ask).toHaveBeenLastCalledWith({
    type: "RepertoireMoves",
    game: 7,
    revision: 3,
    paths: ["Club.zobrist"],
  });
  leave?.();
  const skip = show("black", 4);
  skip?.();
  const disable = show("black", 6);
  await Promise.resolve();
  expect(ask).toHaveBeenCalledTimes(1);
  finish({
    type: "RepertoireMoves",
    moves: [{ from: "e2", to: "e4" }],
    unavailable: false,
  });
  await vi.waitFor(() =>
    expect(onMoves).toHaveBeenLastCalledWith([{ from: "c7", to: "c5" }]),
  );
  expect(ask).toHaveBeenCalledTimes(2);
  expect(ask).toHaveBeenLastCalledWith({
    type: "RepertoireMoves",
    game: 7,
    revision: 6,
    paths: ["Corr.zobrist"],
  });
  disable?.();
  expect(onMoves).toHaveBeenLastCalledWith([]);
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
