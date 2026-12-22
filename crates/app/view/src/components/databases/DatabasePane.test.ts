import { beforeEach, expect, test, vi } from "vitest";
import type { DatabasePositionAnswer } from "../../generated/DatabasePositionAnswer";
import { followPosition } from "./DatabasePane";

const ask = vi.hoisted(() => vi.fn());
vi.mock("../../ipc", () => ({
  ask,
  errorText: (error: unknown) =>
    error instanceof Error ? error.message : String(error),
}));

type Matches = Extract<DatabasePositionAnswer, { type: "Matches" }>;

const matches = (total: number, san: string): Matches => ({
  type: "Matches",
  total,
  moves: [{ san, games: total }],
});

function pendingAnswers() {
  const waiting: {
    answer: (answer: Matches) => void;
    refuse: (cause: unknown) => void;
  }[] = [];
  ask.mockImplementation(
    () =>
      new Promise((resolve, reject) => {
        waiting.push({
          answer: (answer) =>
            resolve({ type: "SearchDatabasePosition", answer }),
          refuse: reject,
        });
      }),
  );
  return waiting;
}

const settled = () => new Promise<void>((resolve) => setTimeout(resolve));

beforeEach(() => {
  ask.mockReset();
});

test("the pane asks for the moves of the board in the chosen collection and shows them", async () => {
  const waiting = pendingAnswers();
  const shown: unknown[] = [];
  const search = followPosition(7, (found) => shown.push(found));

  search.follow({ revision: 10, path: "/games/club.zobrist" });
  expect(ask).toHaveBeenCalledExactlyOnceWith({
    type: "SearchDatabasePosition",
    game: 7,
    revision: 10,
    path: "/games/club.zobrist",
  });
  waiting[0]?.answer(matches(1000, "Bg2"));
  await settled();

  expect(shown).toEqual([
    {
      revision: 10,
      path: "/games/club.zobrist",
      result: {
        type: "Matches",
        total: 1000,
        moves: [{ san: "Bg2", games: 1000 }],
      },
    },
  ]);
  expect(ask).toHaveBeenCalledTimes(1);
});

test("rapid moves while a search runs become one search for the last board, and the older answer is never shown", async () => {
  const waiting = pendingAnswers();
  const shown: unknown[] = [];
  const search = followPosition(7, (found) => shown.push(found));

  search.follow({ revision: 10, path: "/games/club.zobrist" });
  search.follow({ revision: 11, path: "/games/club.zobrist" });
  search.follow({ revision: 12, path: "/games/club.zobrist" });
  search.follow({ revision: 13, path: "/games/club.zobrist" });
  expect(ask).toHaveBeenCalledTimes(1);

  waiting[0]?.answer(matches(900, "e4"));
  await settled();
  expect(shown).toEqual([]);
  expect(ask).toHaveBeenCalledTimes(2);
  expect(ask).toHaveBeenLastCalledWith({
    type: "SearchDatabasePosition",
    game: 7,
    revision: 13,
    path: "/games/club.zobrist",
  });

  waiting[1]?.answer(matches(4, "Nf6"));
  await settled();
  expect(shown).toEqual([
    {
      revision: 13,
      path: "/games/club.zobrist",
      result: {
        type: "Matches",
        total: 4,
        moves: [{ san: "Nf6", games: 4 }],
      },
    },
  ]);
  expect(ask).toHaveBeenCalledTimes(2);
});

test("another collection on the same board gets its own search, and the answer of the first is not shown", async () => {
  const waiting = pendingAnswers();
  const shown: unknown[] = [];
  const search = followPosition(7, (found) => shown.push(found));

  search.follow({ revision: 10, path: "/games/club.zobrist" });
  search.follow({ revision: 10, path: "/games/masters.zobrist" });
  waiting[0]?.answer(matches(900, "e4"));
  await settled();
  expect(shown).toEqual([]);
  expect(ask).toHaveBeenLastCalledWith({
    type: "SearchDatabasePosition",
    game: 7,
    revision: 10,
    path: "/games/masters.zobrist",
  });

  waiting[1]?.answer(matches(12, "d4"));
  await settled();
  expect(shown).toEqual([
    {
      revision: 10,
      path: "/games/masters.zobrist",
      result: {
        type: "Matches",
        total: 12,
        moves: [{ san: "d4", games: 12 }],
      },
    },
  ]);
});

test("a closed pane asks nothing for later boards and shows nothing from the answer on its way", async () => {
  const waiting = pendingAnswers();
  const shown: unknown[] = [];
  const search = followPosition(7, (found) => shown.push(found));

  search.follow({ revision: 10, path: "/games/club.zobrist" });
  search.follow(undefined);
  waiting[0]?.answer(matches(900, "e4"));
  await settled();

  expect(shown).toEqual([]);
  expect(ask).toHaveBeenCalledTimes(1);
});

test("a pane that opens again while its search runs asks once more for the board it then shows", async () => {
  const waiting = pendingAnswers();
  const shown: unknown[] = [];
  const search = followPosition(7, (found) => shown.push(found));

  search.follow({ revision: 10, path: "/games/club.zobrist" });
  search.follow(undefined);
  search.follow({ revision: 11, path: "/games/club.zobrist" });
  expect(ask).toHaveBeenCalledTimes(1);
  waiting[0]?.answer(matches(900, "e4"));
  await settled();
  expect(shown).toEqual([]);
  expect(ask).toHaveBeenCalledTimes(2);

  waiting[1]?.answer(matches(3, "c5"));
  await settled();
  expect(shown).toEqual([
    {
      revision: 11,
      path: "/games/club.zobrist",
      result: {
        type: "Matches",
        total: 3,
        moves: [{ san: "c5", games: 3 }],
      },
    },
  ]);
});

test("reopening the same file at the same position drops the answer from before close", async () => {
  const waiting = pendingAnswers();
  const show = vi.fn();
  const search = followPosition(7, show);
  search.follow({ revision: 10, path: "/games/club.zobrist" });
  search.follow(undefined);
  search.follow({ revision: 10, path: "/games/club.zobrist" });
  waiting[0]?.answer(matches(1, "e4"));
  await settled();
  expect(show).not.toHaveBeenCalled();
  expect(ask).toHaveBeenCalledTimes(2);
  waiting[1]?.answer(matches(2, "d4"));
  await settled();
  expect(show).toHaveBeenCalledWith({
    revision: 10,
    path: "/games/club.zobrist",
    result: matches(2, "d4"),
  });
});

test("a search that fails shows the failure for its board and lets the next board search", async () => {
  const waiting = pendingAnswers();
  const shown: unknown[] = [];
  const search = followPosition(7, (found) => shown.push(found));

  search.follow({ revision: 10, path: "/games/club.zobrist" });
  waiting[0]?.refuse(new Error("The collection is gone."));
  await settled();
  expect(shown).toEqual([
    {
      revision: 10,
      path: "/games/club.zobrist",
      result: { type: "Failed", message: "The collection is gone." },
    },
  ]);

  search.follow({ revision: 11, path: "/games/club.zobrist" });
  expect(ask).toHaveBeenCalledTimes(2);
});
