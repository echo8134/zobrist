import { beforeEach, expect, test, vi } from "vitest";
import { addDatabaseVariation, openPositionGame } from "./DatabasesPage";
import { databases } from "./index";
import { positionSearch } from "./positionSearch";

const ask = vi.hoisted(() => vi.fn());
vi.mock("../../ipc", () => ({ ask, errorText: String }));

const query = { game: 1, revision: 0, path: "One.zobrist", page: 1, san: null };
const comparison = {
  game: 1,
  revision: 0,
  paths: ["One.zobrist", "Two.zobrist"],
  source: null,
  san: null,
  page: 1,
};
const matches = { type: "Matches", total: 0, moves: [], rows: [] };

beforeEach(() => {
  ask.mockReset();
});

test("next game follows matching games and the original position, even after previewing ahead", async () => {
  const row = {
    white: "Ada",
    black: "Ben",
    result: "1-0",
    date: "?",
    event: "?",
  };
  const rows = [
    { ...row, number: 1, ply: 1 },
    { ...row, number: 3, ply: 5 },
  ];
  ask.mockResolvedValue({ answer: { type: "Opened", game: 3 } });
  const { sequence } = await openPositionGame(
    { ...query, san: "e5" },
    { rows, total: 2 },
    "after e4",
    { path: query.path, number: 1, ply: 2, expectedFen: "after e5" },
  );
  expect(sequence.position).toBe(1);
  expect(sequence.total).toBe(2);
  expect(ask).toHaveBeenCalledWith({
    type: "OpenDatabaseGame",
    path: query.path,
    number: 1,
    ply: 2,
    expectedFen: "after e5",
    continuation: { fen: "after e4", ply: 1, san: "e5" },
  });
  await sequence.open(2);
  expect(ask).toHaveBeenLastCalledWith({
    type: "OpenDatabaseGame",
    path: query.path,
    number: 3,
    ply: 5,
    expectedFen: "after e4",
    continuation: { fen: "after e4", ply: 5, san: "e5" },
  });
  await sequence.open(1);
  expect(ask).toHaveBeenLastCalledWith({
    type: "OpenDatabaseGame",
    path: query.path,
    number: 1,
    ply: 1,
    expectedFen: "after e4",
    continuation: { fen: "after e4", ply: 1, san: "e5" },
  });
  await openPositionGame(query, { rows, total: 2 }, "after e4", {
    path: query.path,
    number: 1,
    ply: 1,
    expectedFen: "after e4",
  });
  expect(ask).toHaveBeenLastCalledWith({
    type: "OpenDatabaseGame",
    path: query.path,
    number: 1,
    ply: 1,
    expectedFen: "after e4",
  });
});

test("previewed moves name their match and line, and only an added line redraws the board", async () => {
  const line = {
    game: 1,
    revision: 4,
    path: "One.zobrist",
    number: 2,
    continuation: { fen: "after g6", ply: 4, san: "d4" },
    moves: ["d4", "d5", "Bg2"],
  };
  const board = { revision: 4, place: [0, 0, 0, 0] };
  const draw = vi.fn();
  ask.mockResolvedValueOnce({ answer: { type: "Present" } });
  expect(await addDatabaseVariation(line, board, draw)).toBe(
    "Already in notation.",
  );
  ask.mockResolvedValueOnce({ answer: { type: "Refused" } });
  expect(await addDatabaseVariation(line, board, draw)).toBe(
    "Variation no longer available.",
  );
  expect(draw).not.toHaveBeenCalled();
  expect(ask).toHaveBeenLastCalledWith({
    type: "AddDatabaseVariation",
    game: 1,
    revision: 4,
    path: "One.zobrist",
    number: 2,
    continuation: { fen: "after g6", ply: 4, san: "d4" },
    moves: ["d4", "d5", "Bg2"],
  });
  ask.mockResolvedValueOnce({
    answer: { type: "Added", picture: { revision: 4 } },
  });
  expect(await addDatabaseVariation(line, board, draw)).toBeUndefined();
  expect(draw).toHaveBeenCalledExactlyOnceWith({ revision: 4 }, board);
});

test("next game keeps the comparison query and switches origin across a page boundary", async () => {
  const entry = {
    row: {
      white: "Ada",
      black: "Ben",
      result: "1-0",
      date: "?",
      event: "?",
      number: 55,
    },
    origins: [{ path: "Two.zobrist", number: 55 }],
    ply: 1,
    san: "e5",
  };
  const search = {
    ...comparison,
    san: "e5",
    page: 2,
    since: 2025,
    sourceYears: { "Two.zobrist": { since: 2021, until: 2025 } },
  };
  ask
    .mockResolvedValueOnce({ answer: { type: "Opened", game: 3 } })
    .mockResolvedValueOnce({
      answer: {
        ...matches,
        total: 101,
        rows: Array(100).fill({
          ...entry,
          origins: [{ path: "One.zobrist", number: 750 }],
        }),
      },
    })
    .mockResolvedValueOnce({ answer: { type: "Opened", game: 4 } });
  const { sequence } = await openPositionGame(
    search,
    { rows: [entry], total: 101 },
    "after e4",
    { path: "Two.zobrist", number: 55, ply: 1, expectedFen: "after e4" },
  );
  expect(sequence.position).toBe(101);
  expect(ask).toHaveBeenCalledWith({
    type: "OpenDatabaseGame",
    path: "Two.zobrist",
    number: 55,
    ply: 1,
    expectedFen: "after e4",
  });
  await sequence.open(100);
  expect(ask).toHaveBeenNthCalledWith(2, {
    type: "CompareDatabasePosition",
    ...search,
    positionFen: "after e4",
    page: 1,
  });
  expect(ask).toHaveBeenLastCalledWith({
    type: "OpenDatabaseGame",
    path: "One.zobrist",
    number: 750,
    ply: 1,
    expectedFen: "after e4",
  });
});

test("line checks wait for the reference scan and discard a stale selection", async () => {
  const view = positionSearch({});
  const show = vi.fn();
  const line = { game: 1, revision: 3, editRevision: 7, path: "One.zobrist" };
  const answer = { type: "Refused", reason: "The selected line has changed." };
  let finish = (_answer: unknown) => {};
  ask
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    )
    .mockResolvedValueOnce({ answer });
  view.search(query, () => {});
  await vi.waitFor(() => expect(ask).toHaveBeenCalledOnce());
  const stop = view.checkLine(line, show);
  stop();
  view.checkLine({ ...line, revision: 4, path: "Two.zobrist" }, show);
  expect(ask).toHaveBeenCalledOnce();
  finish({ answer: matches });
  await vi.waitFor(() => expect(show).toHaveBeenCalledWith(answer));
  expect(ask).toHaveBeenCalledTimes(2);
  expect(ask).toHaveBeenLastCalledWith({
    type: "CheckDatabaseLine",
    ...line,
    revision: 4,
    path: "Two.zobrist",
  });
  expect(show).toHaveBeenCalledOnce();
});

test("open faces keep distinct sources and a new face starts without a selection", () => {
  const first = {};
  const second = {};
  positionSearch(first).select("One.zobrist");
  positionSearch(second).select("Two.zobrist");
  expect(positionSearch(first).selected()).toBe("One.zobrist");
  expect(positionSearch(second).selected()).toBe("Two.zobrist");
  expect(positionSearch({}).selected()).toBeUndefined();
});

test("returning to one source chooses a visible reference and restores the comparison", () => {
  const face = {};
  const view = positionSearch(face);
  view.select("Three.zobrist");
  view.compare(comparison.paths);
  expect(positionSearch(face).comparing()).toEqual([
    "One.zobrist",
    "Two.zobrist",
  ]);
  expect(positionSearch({}).comparing()).toBeUndefined();
  view.compare(undefined);
  expect(view.selected()).toBe("One.zobrist");
  expect(view.comparing()).toBeUndefined();
  view.compare([]);
  expect(view.comparing()).toEqual(comparison.paths);
  view.select("Two.zobrist");
  view.compare(undefined);
  expect(view.selected()).toBe("Two.zobrist");
  view.compare(["One.zobrist"]);
  view.compare(undefined);
  expect(view.selected()).toBe("One.zobrist");
  view.select("Three.zobrist");
  view.compare([]);
  expect(view.comparing()).toEqual([]);
});

test("a comparison move is local to the board position, its source and its years", () => {
  const view = positionSearch({});
  view.compare(comparison.paths);
  const move = { game: 1, revision: 2, path: "Two.zobrist", san: "Nf3" };
  view.filterMove(move);
  view.compare(undefined);
  expect(view.moveAt(1, 2)).toEqual(move);
  expect(view.moveAt(1, 3)).toBeUndefined();
  expect(view.moveAt(2, 2)).toBeUndefined();
  expect(positionSearch({}).moveAt(1, 2)).toBeUndefined();
  view.filterYears({ since: 2010 }, ["One.zobrist"]);
  expect(view.moveAt(1, 2)).toEqual(move);
  view.filterYears({ since: 2025 }, ["Two.zobrist"]);
  view.compare([]);
  expect(view.moveAt(1, 2)).toBeUndefined();

  view.filterMove(move);
  view.compare(["One.zobrist"]);
  expect(view.moveAt(1, 2)).toBeUndefined();
});

test("year filters follow a tile when it changes modes, never another tile", () => {
  const search = positionSearch({});
  search.filterYears({ since: 2020, until: 2025 });
  search.compare(comparison.paths);
  expect(search.years()).toEqual({ since: 2020, until: 2025 });
  expect(positionSearch({}).years()).toEqual({});
  search.compare(undefined);
  expect(search.years()).toEqual({ since: 2020, until: 2025 });
  search.filterYears({});
  expect(search.years()).toEqual({});
});

test("comparison years stay with their source when sources change order or switch to Single", () => {
  const face = {};
  const search = positionSearch(face);
  search.select("One.zobrist");
  search.compare(comparison.paths);
  search.filterYears({ since: 2021, until: 2025 }, ["Two.zobrist"]);
  expect(search.years("One.zobrist")).toEqual({});
  expect(search.years("Two.zobrist")).toEqual({ since: 2021, until: 2025 });
  search.compare(["Two.zobrist"]);
  search.compare(["Two.zobrist", "One.zobrist"]);
  search.select("Two.zobrist");
  search.compare(undefined);
  expect(search.years()).toEqual({ since: 2021, until: 2025 });
  search.select("One.zobrist");
  expect(search.years()).toEqual({});
  search.filterYears({ until: 2019 });
  search.compare([]);
  expect(search.years("One.zobrist")).toEqual({ until: 2019 });
  expect(search.years("Two.zobrist")).toEqual({ since: 2021, until: 2025 });

  const another = {};
  databases.beside.copySelection(face, another);
  const copied = positionSearch(another);
  expect(copied.years("Two.zobrist")).toEqual({ since: 2021, until: 2025 });
  copied.filterYears({}, ["Two.zobrist"]);
  expect(copied.years("One.zobrist")).toEqual({ until: 2019 });
  expect(copied.years("Two.zobrist")).toEqual({});
  expect(search.years("Two.zobrist")).toEqual({ since: 2021, until: 2025 });
  search.filterYears({}, comparison.paths);
  expect(search.years("One.zobrist")).toEqual({});
  expect(search.years("Two.zobrist")).toEqual({});
});

test("a restart keeps the local databases of a tile and never an online source", () => {
  const { saveSelection, restoreSelection } = databases.beside;
  const reopen = (face: object) => {
    const text = JSON.stringify(saveSelection(face));
    const next = {};
    restoreSelection(next, JSON.parse(text));
    return positionSearch(next);
  };
  const face = {};
  const search = positionSearch(face);
  search.select("Two.zobrist");
  expect(reopen(face).selected()).toBe("Two.zobrist");
  expect(reopen(face).comparing()).toBeUndefined();

  search.compare(["One.zobrist", "lichess:Masters", "cloud:archive"]);
  expect(reopen(face).comparing()).toEqual(["One.zobrist"]);
  search.compare(["lichess:Masters"]);
  expect(reopen(face).comparing()).toBeUndefined();
  search.setExplorer("Masters");
  expect(reopen(face).remote()).toBeUndefined();
  expect(reopen(face).selected()).toBe("Two.zobrist");

  const damaged = {};
  for (const saved of [undefined, null, 5, { compared: [1], path: 2 }])
    restoreSelection(damaged, saved);
  expect(positionSearch(damaged).comparing()).toBeUndefined();
  expect(positionSearch(damaged).selected()).toBeUndefined();
});

test("changing the comparison filter skips stale scans and sends the selected page to Rust", async () => {
  const view = positionSearch({});
  const show = vi.fn();
  ask.mockResolvedValueOnce({ answer: matches });
  const leave = view.lookup(comparison, show);
  leave();
  view.lookup(
    { ...comparison, source: "Two.zobrist", san: "Nf3", page: 2 },
    show,
  );
  await vi.waitFor(() => expect(show).toHaveBeenCalledWith(matches));
  expect(ask).toHaveBeenCalledOnce();
  expect(ask).toHaveBeenCalledWith({
    type: "CompareDatabasePosition",
    ...comparison,
    source: "Two.zobrist",
    san: "Nf3",
    page: 2,
  });
});

test("the same face waits for its last scan when a different board mounts", async () => {
  const face = {};
  const show = vi.fn();
  let finish = (_answer: unknown) => {};
  ask
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    )
    .mockResolvedValueOnce({ answer: matches });
  const leave = positionSearch(face).search(query, show);
  await Promise.resolve();
  leave();
  positionSearch(face).search({ ...query, game: 2 }, show);
  await Promise.resolve();
  const started = ask.mock.calls.length;
  finish({ answer: { type: "Refused", reason: "Old board" } });
  await vi.waitFor(() => expect(show).toHaveBeenCalledWith(matches));
  expect(started).toBe(1);
  expect(show).toHaveBeenCalledOnce();
});

test("a board walk and source change discard stale rows and run only the last waiting scan", async () => {
  const { search } = positionSearch({});
  const show = vi.fn();
  let finish = (_answer: unknown) => {};
  ask
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    )
    .mockResolvedValueOnce({ answer: matches });
  const leave = search(query, show);
  await vi.waitFor(() => expect(ask).toHaveBeenCalledOnce());
  leave();
  const skip = search({ ...query, revision: 1 }, show);
  skip();
  search({ ...query, revision: 2, path: "Two.zobrist" }, show);
  expect(ask).toHaveBeenCalledOnce();
  finish({ answer: { type: "Refused", reason: "File unavailable" } });
  await vi.waitFor(() => expect(show).toHaveBeenCalledWith(matches));
  expect(show).toHaveBeenCalledOnce();
  expect(ask).toHaveBeenCalledTimes(2);
  expect(ask).toHaveBeenLastCalledWith({
    type: "SearchDatabasePosition",
    ...query,
    revision: 2,
    path: "Two.zobrist",
  });
});

test("a closed tile ignores its answer without holding up another tile", async () => {
  const closed = vi.fn();
  const visible = vi.fn();
  let finish = (_answer: unknown) => {};
  ask
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    )
    .mockRejectedValueOnce("Missing collection");
  const leave = positionSearch({}).search(query, closed);
  positionSearch({}).search({ ...query, path: "Missing.zobrist" }, visible);
  await vi.waitFor(() =>
    expect(visible).toHaveBeenCalledWith({
      type: "Refused",
      reason: "Missing collection",
    }),
  );
  leave();
  finish({ answer: matches });
  await Promise.resolve();
  expect(closed).not.toHaveBeenCalled();
});

test("reopening the same source at the same position drops the answer from before the close", async () => {
  const { search } = positionSearch({});
  const show = vi.fn();
  let finish = (_answer: unknown) => {};
  ask
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    )
    .mockResolvedValueOnce({ answer: { ...matches, total: 2 } });
  const leave = search(query, show);
  await vi.waitFor(() => expect(ask).toHaveBeenCalledOnce());
  leave();
  search(query, show);
  finish({ answer: { ...matches, total: 1 } });
  await vi.waitFor(() =>
    expect(show).toHaveBeenCalledWith({ ...matches, total: 2 }),
  );
  expect(show).toHaveBeenCalledOnce();
  expect(ask).toHaveBeenCalledTimes(2);
});

test("a scan that fails lets the next board search in the same tile", async () => {
  const { search } = positionSearch({});
  const show = vi.fn();
  ask
    .mockRejectedValueOnce("The collection is gone.")
    .mockResolvedValueOnce({ answer: matches });
  search(query, show);
  await vi.waitFor(() =>
    expect(show).toHaveBeenCalledWith({
      type: "Refused",
      reason: "The collection is gone.",
    }),
  );
  search({ ...query, revision: 1 }, show);
  await vi.waitFor(() => expect(show).toHaveBeenLastCalledWith(matches));
  expect(show).toHaveBeenCalledTimes(2);
  expect(ask).toHaveBeenCalledTimes(2);
});
