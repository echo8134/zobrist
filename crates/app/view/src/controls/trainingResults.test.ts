import { beforeEach, expect, test, vi } from "vitest";

const ask = vi.hoisted(() => vi.fn());
vi.mock("../ipc", () => ({ ask }));
let syncTraining: typeof import("./trainingResults").syncTraining;
let syncTrainingSoon: typeof import("./trainingResults").syncTrainingSoon;
beforeEach(async () => {
  ask.mockReset();
  vi.useFakeTimers();
  // Each test starts without the pause of the one before.
  vi.resetModules();
  ({ syncTraining, syncTrainingSoon } = await import("./trainingResults"));
});

test("answers in quick succession are sent together", async () => {
  ask.mockResolvedValue({ type: "SyncTraining", changed: false, delay: null });
  syncTrainingSoon();
  await vi.advanceTimersByTimeAsync(1500);
  syncTrainingSoon();
  await vi.advanceTimersByTimeAsync(1500);
  expect(ask).toHaveBeenCalledTimes(0);
  await vi.advanceTimersByTimeAsync(500);
  expect(ask).toHaveBeenCalledTimes(1);
});

test("a result during a running sync is sent right after it", async () => {
  const waiting: (() => void)[] = [];
  ask.mockImplementation(
    () =>
      new Promise((resolve) =>
        waiting.push(() =>
          resolve({ type: "SyncTraining", changed: false, delay: null }),
        ),
      ),
  );
  const first = syncTraining();
  void syncTraining();
  void syncTraining();
  expect(ask).toHaveBeenCalledTimes(1);
  waiting[0]?.();
  await vi.advanceTimersByTimeAsync(0);
  expect(ask).toHaveBeenCalledTimes(2);
  waiting[1]?.();
  await first;
  expect(ask).toHaveBeenCalledTimes(2);
});

test("a failed sync doesn't stop the next one", async () => {
  ask.mockRejectedValueOnce(new Error("damaged"));
  await syncTraining();
  ask.mockResolvedValue({ type: "SyncTraining", changed: false, delay: null });
  await syncTraining();
  expect(ask).toHaveBeenCalledTimes(2);
});

const seconds = (count: number) => vi.advanceTimersByTimeAsync(count * 1000);

test("a busy server is left alone for longer each time", async () => {
  ask.mockResolvedValue({
    type: "SyncTraining",
    changed: false,
    delay: "Busy",
  });
  await syncTraining();
  // Opening a page and answering don't ask it earlier.
  await syncTraining();
  syncTrainingSoon();
  await seconds(9);
  expect(ask).toHaveBeenCalledTimes(1);
  await seconds(1);
  expect(ask).toHaveBeenCalledTimes(2);
  await seconds(19);
  expect(ask).toHaveBeenCalledTimes(2);
  await seconds(1);
  expect(ask).toHaveBeenCalledTimes(3);
  // 40, 80, 160, 320 and 640 seconds, and then always 15 minutes.
  await seconds(1240);
  expect(ask).toHaveBeenCalledTimes(8);
  await seconds(899);
  expect(ask).toHaveBeenCalledTimes(8);
  await seconds(1);
  expect(ask).toHaveBeenCalledTimes(9);
  await seconds(900);
  expect(ask).toHaveBeenCalledTimes(10);
});

test("after an answer the pauses start short again", async () => {
  const busy = { type: "SyncTraining", changed: false, delay: "Busy" };
  ask.mockResolvedValueOnce(busy).mockResolvedValueOnce(busy);
  ask.mockResolvedValueOnce({ ...busy, delay: null }).mockResolvedValue(busy);
  await syncTraining();
  await seconds(30);
  expect(ask).toHaveBeenCalledTimes(3);
  await seconds(3600);
  expect(ask).toHaveBeenCalledTimes(3);
  await syncTraining();
  await seconds(10);
  expect(ask).toHaveBeenCalledTimes(5);
});

test("without a connection a page that opens tries at once", async () => {
  ask.mockResolvedValueOnce({
    type: "SyncTraining",
    changed: false,
    delay: "Offline",
  });
  ask.mockResolvedValue({ type: "SyncTraining", changed: false, delay: null });
  await syncTraining();
  await syncTraining();
  expect(ask).toHaveBeenCalledTimes(2);
  await seconds(3600);
  expect(ask).toHaveBeenCalledTimes(2);
});
