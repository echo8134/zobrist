import { beforeEach, expect, test, vi } from "vitest";
import { syncTraining, syncTrainingSoon } from "./trainingResults";

const ask = vi.hoisted(() => vi.fn());
vi.mock("../ipc", () => ({ ask }));
beforeEach(() => {
  ask.mockReset();
  vi.useFakeTimers();
});

test("answers in quick succession are sent together", async () => {
  ask.mockResolvedValue({ type: "SyncTraining", changed: false });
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
        waiting.push(() => resolve({ type: "SyncTraining", changed: false })),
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
  ask.mockResolvedValue({ type: "SyncTraining", changed: false });
  await syncTraining();
  expect(ask).toHaveBeenCalledTimes(2);
});
