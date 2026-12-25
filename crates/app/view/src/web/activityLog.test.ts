import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { ActivityAnswer } from "../controls/activityEvents";
import { activityLog } from "./activityLog";
import { client } from "./api";

const MINUTE = 60_000;
const yes: ActivityAnswer = { log: "yes", topics: true, text: 1 };
const no: ActivityAnswer = { log: "no", text: 1 };
const flip = { kind: "clicked", button: "flip-board" } as const;
const settings = { kind: "opened", page: "settings" } as const;

type Sent = { batch: string; sent: number; entries: object[] };
const request = vi.fn<typeof fetch>();
const expired = vi.fn();
/** What the server answers to batches, one after another, and 200 after that. */
let answers: (number | "offline" | { retryAfter: string })[];
let stored: ActivityAnswer | null | 404;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_800_000_000_000);
  answers = [];
  stored = yes;
  expired.mockReset();
  request.mockReset().mockImplementation(async (url, options) => {
    if (url === "/api/activity/settings") {
      if (options?.method === "PUT") stored = JSON.parse(`${options.body}`);
      return stored === 404
        ? Response.json({ error: "Unknown endpoint." }, { status: 404 })
        : Response.json(stored);
    }
    const status = options?.method === "POST" ? (answers.shift() ?? 200) : 200;
    if (status === "offline") throw new TypeError("Failed to fetch");
    if (typeof status === "object")
      return Response.json(
        { error: "Too much." },
        { status: 429, headers: { "Retry-After": status.retryAfter } },
      );
    return Response.json({ skipped: 0 }, { status });
  });
  vi.stubGlobal("fetch", request);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function opened() {
  const log = activityLog(client("code", expired));
  await log.read();
  return log;
}

const calls = (method: string) =>
  request.mock.calls.filter(([, options]) => options?.method === method);
const batches = (): Sent[] =>
  calls("POST").map(([, options]) => JSON.parse(`${options?.body}`));

test("sends a minute of use as one batch and counts the same button in a row once", async () => {
  const log = await opened();
  log.record(flip);
  vi.advanceTimersByTime(10_000);
  log.record(flip);
  log.record(settings);
  log.record(flip);
  await vi.advanceTimersByTimeAsync(MINUTE - 10_001);
  expect(batches()).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(batches()).toEqual([
    {
      batch: expect.stringMatching(/^[0-9a-f-]{36}$/),
      app: "web",
      sent: 1_800_000_060,
      entries: [
        { time: 1_800_000_000, ...flip, count: 2 },
        { time: 1_800_000_010, ...settings },
        { time: 1_800_000_010, ...flip, count: 1 },
      ],
    },
  ]);
  await vi.advanceTimersByTimeAsync(10 * MINUTE);
  expect(batches()).toHaveLength(1);
});

test("records nothing without a yes", async () => {
  for (const answer of [null, no, 404] as const) {
    stored = answer;
    const log = await opened();
    expect(log.current()).toEqual(answer === 404 ? undefined : answer);
    log.record(flip);
    await vi.advanceTimersByTimeAsync(2 * MINUTE);
  }
  const unread = activityLog(client("code", expired));
  unread.record(flip);
  await vi.advanceTimersByTimeAsync(2 * MINUTE);
  expect(batches()).toEqual([]);
});

test("records from the yes on", async () => {
  stored = null;
  const log = await opened();
  log.record(settings);
  const heard = vi.fn();
  log.subscribe(heard);
  await log.change(yes);
  expect(heard).toHaveBeenCalledOnce();
  expect(log.current()).toEqual(yes);
  log.record(flip);
  await vi.advanceTimersByTimeAsync(MINUTE);
  expect(batches()[0]?.entries).toEqual([
    { time: 1_800_000_000, ...flip, count: 1 },
  ]);
});

test("a no stops the recording, even when the server cannot store it", async () => {
  const log = await opened();
  log.record(flip);
  request.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await expect(log.change(no)).rejects.toThrow(
    "Could not reach Zobrist. Try again.",
  );
  expect(log.current()).toEqual(yes);
  log.record(flip);
  await vi.advanceTimersByTimeAsync(2 * MINUTE);
  expect(batches()).toEqual([]);
});

test("a no right after a yes wins", async () => {
  stored = null;
  const log = await opened();
  await Promise.all([log.change(yes), log.change(no)]);
  expect(stored).toEqual(no);
  expect(log.current()).toEqual(no);
});

test("sends the same batch again after a minute, or when the server wants it", async () => {
  for (const [status, delay] of [
    ["offline", MINUTE],
    [500, MINUTE],
    [502, MINUTE],
    [{ retryAfter: "90" }, 1.5 * MINUTE],
    [{ retryAfter: "3600" }, 60 * MINUTE],
    [429, 60 * MINUTE],
  ] as const) {
    request.mockClear();
    answers = [status];
    const log = await opened();
    log.record(flip);
    await vi.advanceTimersByTimeAsync(MINUTE);
    log.record(settings);
    await vi.advanceTimersByTimeAsync(delay - 1);
    expect(batches()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    const [first, second] = batches();
    expect(second).toEqual({
      ...first,
      sent: (first?.sent ?? 0) + delay / 1000,
    });
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(batches()[2]?.entries).toEqual([expect.objectContaining(settings)]);
  }
});

test("a click while a batch is on its way does not shorten the wait", async () => {
  const log = await opened();
  log.record(flip);
  let refuse = () => {};
  request.mockReturnValueOnce(
    new Promise((resolve) => {
      refuse = () => resolve(Response.json({}, { status: 429 }));
    }),
  );
  await vi.advanceTimersByTimeAsync(MINUTE);
  log.record(settings);
  refuse();
  await vi.advanceTimersByTimeAsync(59 * MINUTE);
  expect(batches()).toHaveLength(1);
});

test("drops a batch that the server refuses for good and goes on", async () => {
  for (const status of [400, 413, 422]) {
    request.mockClear();
    answers = [status];
    const log = await opened();
    log.record(flip);
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(batches()).toHaveLength(1);
    log.record(settings);
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(batches()[1]?.entries).toEqual([expect.objectContaining(settings)]);
  }
});

test("stops when the session, the yes or the log of the server is gone", async () => {
  for (const [status, now, shown] of [
    [401, yes, yes],
    [403, no, no],
    [404, 404, undefined],
  ] as const) {
    request.mockClear();
    const log = await opened();
    log.record(flip);
    answers = [status];
    stored = now;
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(log.current()).toEqual(shown);
    log.record(settings);
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(batches()).toHaveLength(1);
    stored = yes;
  }
  expect(expired).toHaveBeenCalledOnce();
});

test("deletes what is recorded and what still waits, and then goes on", async () => {
  const log = await opened();
  log.record(flip);
  await log.forget();
  expect(calls("DELETE").map(([url]) => url)).toEqual(["/api/activity"]);
  await vi.advanceTimersByTimeAsync(MINUTE);
  expect(batches()).toEqual([]);
  log.record(settings);
  await vi.advanceTimersByTimeAsync(MINUTE);
  expect(batches()[0]?.entries).toEqual([expect.objectContaining(settings)]);
});

test("the deletion waits for a batch on its way, which would stay otherwise", async () => {
  const log = await opened();
  log.record(flip);
  let answer = () => {};
  request.mockReturnValueOnce(
    new Promise((resolve) => {
      answer = () => resolve(Response.json({ skipped: 0 }));
    }),
  );
  await vi.advanceTimersByTimeAsync(MINUTE);
  const deletion = log.forget();
  await vi.advanceTimersByTimeAsync(1000);
  expect(calls("DELETE")).toEqual([]);
  answer();
  await deletion;
  expect(calls("DELETE")).toHaveLength(1);
});

test("the last batch leaves with the page and is not sent twice when the page comes back", async () => {
  const log = await opened();
  log.leave();
  log.record(flip);
  log.leave();
  expect(calls("POST")[0]?.[1]).toMatchObject({ keepalive: true });
  expect(batches()[0]?.entries).toEqual([expect.objectContaining(flip)]);
  await vi.advanceTimersByTimeAsync(5 * MINUTE);
  expect(batches()).toHaveLength(1);
  log.record(settings);
  await vi.advanceTimersByTimeAsync(MINUTE);
  expect(batches()[1]?.entries).toEqual([expect.objectContaining(settings)]);
  expect(calls("POST")[1]?.[1]).toMatchObject({ keepalive: false });
});

test("a page that goes does not send a batch early that has to wait", async () => {
  answers = [{ retryAfter: "3600" }];
  const log = await opened();
  log.record(flip);
  await vi.advanceTimersByTimeAsync(MINUTE);
  log.record(settings);
  log.leave();
  await vi.advanceTimersByTimeAsync(MINUTE);
  expect(batches()).toHaveLength(1);
});

test("a session that ends takes its entries along", async () => {
  const log = await opened();
  log.record(flip);
  log.close();
  log.record(flip);
  const late = activityLog(client("code", expired));
  const reading = late.read();
  late.close();
  await reading;
  late.record(flip);
  await vi.advanceTimersByTimeAsync(5 * MINUTE);
  expect(batches()).toEqual([]);
});

test("keeps the newest 1,000 entries, and a full batch stays within 64 KiB", async () => {
  answers = ["offline"];
  const log = await opened();
  for (let index = 0; index < 1100; index++) {
    log.record(settings);
    vi.setSystemTime(Date.now() + 1);
  }
  const first = Date.now();
  await vi.advanceTimersByTimeAsync(3 * MINUTE);
  const sent = batches();
  expect(sent.map(({ entries }) => entries.length)).toEqual([500, 500, 500]);
  expect(sent[1]?.batch).toBe(sent[0]?.batch);
  expect(first).toBeGreaterThan(1_800_000_001_000);
  for (const batch of sent)
    expect(JSON.stringify(batch).length).toBeLessThan(64 * 1024);
});
