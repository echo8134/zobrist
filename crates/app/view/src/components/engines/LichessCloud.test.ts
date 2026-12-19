import { afterEach, expect, test, vi } from "vitest";

const ask = vi.hoisted(() => vi.fn());
vi.mock("../../ipc", () => ({ ask }));

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
  vi.resetModules();
});

test("only the latest stable revision is sent and disabling discards delayed results", async () => {
  vi.useFakeTimers();
  const { lookupPosition } = await import("./LichessCloud");
  const show = vi.fn();
  let respond!: (answer: unknown) => void;
  const reply = new Promise((resolve) => {
    respond = resolve;
  });
  ask
    .mockReturnValueOnce(reply)
    .mockResolvedValue({ answer: { type: "Missing" } });
  const first = lookupPosition(7, 1, true, show);
  await vi.advanceTimersByTimeAsync(300);
  first();
  const second = lookupPosition(7, 2, true, show);
  await vi.advanceTimersByTimeAsync(399);
  expect(ask).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(ask).toHaveBeenCalledExactlyOnceWith({
    type: "LookupCloud",
    game: 7,
    revision: 2,
  });
  second();
  const third = lookupPosition(7, 3, true, show);
  await vi.advanceTimersByTimeAsync(900);
  expect(ask).toHaveBeenCalledTimes(1);
  third();
  lookupPosition(7, 4, true, show);
  respond({ answer: { type: "Evaluated", depth: 32, lines: [] } });
  await vi.advanceTimersByTimeAsync(1999);
  expect(show).not.toHaveBeenCalled();
  expect(ask).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(100);
  expect(ask).toHaveBeenLastCalledWith({
    type: "LookupCloud",
    game: 7,
    revision: 4,
  });
  expect(show).toHaveBeenCalledExactlyOnceWith({ type: "Missing" });
  await vi.advanceTimersByTimeAsync(60000);
  expect(ask).toHaveBeenCalledTimes(2);
});

test("disabling a queued position prevents its transmission", async () => {
  vi.useFakeTimers();
  const { lookupPosition } = await import("./LichessCloud");
  const show = vi.fn();
  ask.mockResolvedValue({ answer: { type: "Missing" } });
  lookupPosition(7, 1, false, show);
  await vi.advanceTimersByTimeAsync(5);
  const cancel = lookupPosition(7, 2, true, show);
  await vi.advanceTimersByTimeAsync(500);
  cancel();
  await vi.advanceTimersByTimeAsync(5000);
  expect(ask).toHaveBeenCalledExactlyOnceWith({
    type: "LookupCloud",
    game: 7,
    revision: 1,
  });
});

test("unavailable and paused cloud answers do not trigger retries", async () => {
  vi.useFakeTimers();
  const { lookupPosition } = await import("./LichessCloud");
  const show = vi.fn();
  const paused = {
    type: "Refused",
    reason: "Lichess has paused requests. Wait at least a minute.",
  };
  ask
    .mockRejectedValueOnce(Error("timeout"))
    .mockResolvedValueOnce({ answer: paused });
  lookupPosition(7, 1, true, show);
  await vi.advanceTimersByTimeAsync(12000);
  expect(show).toHaveBeenCalledExactlyOnceWith({
    type: "Refused",
    reason: "Lichess Cloud is unavailable. Try again later.",
  });
  lookupPosition(7, 2, true, show);
  await vi.advanceTimersByTimeAsync(120000);
  expect(show).toHaveBeenLastCalledWith(paused);
  expect(ask).toHaveBeenCalledTimes(2);
});
