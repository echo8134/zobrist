import { expect, test, vi } from "vitest";
import type { TrainingNews, TrainingResult } from "./api";
import { trainingResults, waitingResults } from "./training";

/** Collects what Rust would count. */
class BrowserResults {
  counted: string[] = [];
  add(id: string) {
    this.counted.push(id);
  }
  free() {}
}

/** An account as the server keeps it. A marker is the round and the place in the list. */
function account(...entries: TrainingResult[]) {
  const server = {
    entries,
    round: 1,
    saving: true,
    /** Why a marker of an earlier round is out of date. */
    restart: "forget" as "forget" | "merge",
    refuses: [] as string[],
    /** How many entries one answer holds. */
    page: 100,
  };
  const syncTraining = vi.fn(
    async (
      marker: string | null,
      sent: TrainingResult[],
    ): Promise<TrainingNews> => {
      const [round, place] = (marker ?? "0 0").split(" ").map(Number);
      const restart = !marker
        ? "merge"
        : round === server.round
          ? undefined
          : server.restart;
      const taken = sent.filter(({ id }) => !server.refuses.includes(id));
      const known = new Set(server.entries.map(({ id }) => id));
      const start = restart ? 0 : (place ?? 0);
      const end = Math.min(server.entries.length, start + server.page);
      const more = end < server.entries.length;
      const news = server.entries.slice(start, end);
      let seen = end;
      if (!restart && server.saving) {
        const added = taken.filter(({ id }) => !known.has(id));
        server.entries.push(...added);
        if (!more) seen += added.length;
      }
      return {
        saving: server.saving,
        ...(restart && { restart }),
        entries: news,
        marker: `${server.round} ${seen}`,
        more,
        refused: restart
          ? []
          : sent
              .filter(({ id }) => server.refuses.includes(id))
              .map(({ id }) => ({ id })),
      };
    },
  );
  return { server, api: { syncTraining } };
}

function storage(): Storage {
  const kept: Record<string, string> = {};
  const methods = {
    getItem: (key: string) => kept[key] ?? null,
    setItem: (key: string, value: string) => {
      kept[key] = value;
    },
    removeItem: (key: string) => {
      delete kept[key];
    },
  };
  for (const [name, value] of Object.entries(methods))
    Object.defineProperty(kept, name, { value });
  return kept as unknown as Storage;
}

type Api = ReturnType<typeof account>["api"];
function browser(api: Api, kept = storage()) {
  const waiting = waitingResults("ada", () => kept);
  const training = trainingResults(
    api,
    { BrowserResults: BrowserResults as never },
    waiting,
  );
  return {
    kept,
    training,
    waits: () => waiting.entries().map(({ body }) => body),
    counted: () => (training.read() as unknown as BrowserResults).counted,
  };
}

const first: TrainingResult = { id: "AAAAAAAAAAAAAAAA", body: { at: 1 } };
const second: TrainingResult = { id: "BBBBBBBBBBBBBBBB", body: { at: 2 } };
const third: TrainingResult = { id: "CCCCCCCCCCCCCCCC", body: { at: 3 } };

test("a new result reaches the account and another browser once", async () => {
  const { server, api } = account(first);
  const here = browser(api);
  const there = browser(api);
  await there.training.sync();
  here.training.add('{"at":2}');
  expect(here.waits()).toEqual([{ at: 2 }]);
  await here.training.sync();
  expect(server.entries.map(({ body }) => body)).toEqual([
    { at: 1 },
    { at: 2 },
  ]);
  expect(server.entries[1]?.id).toMatch(/^[A-Za-z0-9_-]{16}$/);
  expect(here.waits()).toEqual([]);
  await there.training.sync();
  await there.training.sync();
  const both = server.entries.map(({ id }) => id);
  expect(there.counted()).toEqual(both);
  expect(here.counted().toSorted()).toEqual(both.toSorted());
});

test("a result whose answer got lost is sent again and counts once", async () => {
  const { server, api } = account();
  const { training, waits, kept } = browser(api);
  await training.sync();
  const { syncTraining } = api;
  const lost: Api = {
    syncTraining: vi.fn(async (...sent: Parameters<typeof syncTraining>) => {
      await syncTraining(...sent);
      throw new Error("Connection lost");
    }),
  };
  const offline = browser(lost, kept);
  offline.training.add('{"at":2}');
  await offline.training.sync();
  expect(waits()).toEqual([{ at: 2 }]);

  // The next visit finds the result in the browser.
  const next = browser(api, kept);
  expect(next.counted()).toHaveLength(1);
  await next.training.sync();
  await next.training.sync();
  expect(server.entries.map(({ body }) => body)).toEqual([{ at: 2 }]);
  expect(next.counted()).toHaveLength(1);
  expect(next.waits()).toEqual([]);
});

test("a long list comes in parts", async () => {
  const { server, api } = account(first, second, third);
  server.page = 1;
  const { training, counted } = browser(api);
  await training.sync();
  expect(counted()).toEqual([first.id, second.id, third.id]);
});

test("deleted results go from the browser too", async () => {
  const { server, api } = account(first, second);
  const { training, counted, waits } = browser(api);
  await training.sync();
  expect(counted()).toEqual([first.id, second.id]);
  server.entries = [];
  server.round = 2;
  await training.sync();
  expect(counted()).toEqual([]);
  expect(waits()).toEqual([]);
  expect(server.entries).toEqual([]);
});

test("an account from an older backup gets back what this browser knows", async () => {
  const { server, api } = account(first, second);
  const { training } = browser(api);
  await training.sync();
  server.entries = [first, third];
  server.round = 2;
  server.restart = "merge";
  await training.sync();
  expect(server.entries).toEqual([first, third, second]);
});

test("results wait in the browser while the account does not save", async () => {
  const { server, api } = account();
  server.saving = false;
  const { training, waits, counted } = browser(api);
  training.add('{"at":2}');
  await training.sync();
  expect(counted()).toHaveLength(1);
  expect(waits()).toEqual([{ at: 2 }]);
  server.saving = true;
  await training.sync();
  expect(waits()).toEqual([]);
  expect(server.entries).toHaveLength(1);
});

test("a refused result stays in the browser and is not sent again on this visit", async () => {
  const { server, api } = account();
  const kept = storage();
  waitingResults("ada", () => kept).add(first);
  server.refuses = [first.id];
  const { training, waits } = browser(api, kept);
  await training.sync();
  expect(waits()).toEqual([{ at: 1 }]);
  api.syncTraining.mockClear();
  await training.sync();
  expect(api.syncTraining.mock.calls.map(([, sent]) => sent)).toEqual([[]]);
});

test("another account does not get the results that wait here", async () => {
  const kept = storage();
  waitingResults("ada", () => kept).add(first);
  expect(waitingResults("ben", () => kept).entries()).toEqual([]);
  expect(waitingResults("ada", () => kept).entries()).toEqual([first]);
});

test("a damaged result does not stop the others", async () => {
  const { server, api } = account();
  const kept = storage();
  waitingResults("ada", () => kept).add(first);
  kept.setItem(`zobrist.training.ada.${second.id}`, '{"at":');
  kept.setItem(`zobrist.training.ada.${third.id}`, "7");
  kept.setItem("zobrist.training.ada.short", "{}");
  const { training, counted } = browser(api, kept);
  await training.sync();
  expect(counted()).toEqual([first.id]);
  expect(server.entries).toEqual([first]);
});

test("another tab counts a result that waits for the connection", async () => {
  const kept = storage();
  const offline: Api = {
    syncTraining: vi.fn().mockRejectedValue(new Error("Offline")),
  };
  const here = browser(offline, kept);
  const there = browser(offline, kept);
  here.training.add('{"at":2}');
  await here.training.sync();
  expect(there.counted()).toHaveLength(1);
});

test("a list that breaks off is still completed from this browser", async () => {
  const { server, api } = account(first, second, third);
  const { training } = browser(api);
  await training.sync();
  // An older copy of the account, whose list comes in two parts.
  server.entries = [first, third];
  server.round = 2;
  server.restart = "merge";
  server.page = 1;
  const { syncTraining } = api;
  const answer = syncTraining.getMockImplementation();
  if (!answer) throw new Error("The account has to answer");
  syncTraining
    .mockImplementationOnce(answer)
    .mockRejectedValueOnce(new Error("Connection lost"));
  await training.sync();
  expect(server.entries).toEqual([first, third]);
  await training.sync();
  expect(server.entries).toEqual([first, third, second]);
});

test("many results behind a slow answer go out together", async () => {
  const { api } = account();
  const { training } = browser(api);
  let arrive = () => {};
  const news = { saving: true, entries: [], more: false, refused: [] };
  api.syncTraining.mockImplementationOnce(
    () =>
      new Promise((done) => {
        arrive = () => done({ ...news, marker: "1 0" });
      }),
  );
  const slow = training.sync();
  await vi.waitFor(() => expect(api.syncTraining).toHaveBeenCalledTimes(1));
  for (const at of [1, 2, 3]) training.add(`{"at":${at}}`);
  arrive();
  await slow;
  await training.sync();
  const sent = api.syncTraining.mock.calls.map(([, entries]) => entries.length);
  expect(sent.slice(0, 2)).toEqual([0, 3]);
});

test("the account gets a puzzle without its name and rating on Lichess", async () => {
  const { server, api } = account();
  const { training, waits } = browser(api);
  const result = { type: "puzzle", position: "4k3 b - -", at: 1, solved: true };
  const lichess = { id: "00008", rating: 1866, deviation: 76 };
  server.saving = false;
  training.add(JSON.stringify({ ...result, lichess }));
  await training.sync();
  expect(waits()).toEqual([{ ...result, lichess }]);
  server.saving = true;
  await training.sync();
  expect(server.entries.map(({ body }) => body)).toEqual([result]);
  for (const [, sent] of api.syncTraining.mock.calls)
    expect(JSON.stringify(sent)).not.toContain("lichess");
});
