import { useEffect, useState, useSyncExternalStore } from "react";
import { ask } from "../ipc";

/** Goes up when another device added or deleted training results. */
let revision = 0;
const listeners = new Set<() => void>();
function subscribe(hear: () => void) {
  listeners.add(hear);
  return () => {
    listeners.delete(hear);
  };
}

let running = false;
let again = false;

/** Brings the results of this computer and of the Zobrist account together. */
export async function syncTraining() {
  if (running) {
    again = true;
    return;
  }
  running = true;
  do {
    again = false;
    try {
      const { changed } = await ask({ type: "SyncTraining" });
      if (changed) {
        revision += 1;
        for (const hear of listeners) hear();
      }
    } catch {
      // The page that reads a damaged file reports it.
    }
  } while (again);
  running = false;
}

let soon: ReturnType<typeof setTimeout> | undefined;

/** Sends what the player just answered. Answers in quick succession go together. */
export function syncTrainingSoon() {
  clearTimeout(soon);
  soon = setTimeout(() => void syncTraining(), 2000);
}

/** The revision to read the results at, and how to keep it while the player is answering. */
export function useTrainingResults(active: boolean) {
  const latest = useSyncExternalStore(
    subscribe,
    () => revision,
    () => revision,
  );
  const [held, setHeld] = useState<number | null>(null);
  useEffect(() => {
    if (active) void syncTraining();
  }, [active]);
  return {
    results: held ?? latest,
    hold: () => setHeld((earlier) => earlier ?? latest),
  };
}
