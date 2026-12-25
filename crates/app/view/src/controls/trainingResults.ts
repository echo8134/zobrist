import { useEffect, useState, useSyncExternalStore } from "react";
import { ask } from "../ipc";

/** Goes up when training results were deleted, or came from another device. */
let revision = 0;
const listeners = new Set<() => void>();
function subscribe(hear: () => void) {
  listeners.add(hear);
  return () => {
    listeners.delete(hear);
  };
}

/** Has every page read the results again. */
export function trainingResultsChanged() {
  revision += 1;
  for (const hear of listeners) hear();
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
      if (changed) trainingResultsChanged();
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

/** The revision to read the results at, and how to keep it until the player leaves the page. */
export function useTrainingResults(active: boolean) {
  const latest = useSyncExternalStore(
    subscribe,
    () => revision,
    () => revision,
  );
  const [held, setHeld] = useState<number | null>(null);
  useEffect(() => {
    if (active) void syncTraining();
    else setHeld(null);
  }, [active]);
  return {
    results: held ?? latest,
    hold: () => setHeld((earlier) => earlier ?? latest),
  };
}
