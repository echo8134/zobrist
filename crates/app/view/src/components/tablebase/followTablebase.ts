import { useEffect, useState, useSyncExternalStore } from "react";
import { takeLichessTurn } from "../../component";
import type { TablebaseAnswer } from "../../generated/TablebaseAnswer";
import { ask } from "../../ipc";

const key = "zobrist.askLichessTablebase";

function readChoice() {
  try {
    return window.localStorage.getItem(key) === "true";
  } catch {
    return false;
  }
}

// The player agrees once to send positions to Lichess. Every board follows that choice.
let asking = readChoice();
const listeners = new Set<() => void>();

export function askLichess(next: boolean) {
  asking = next;
  try {
    if (next) window.localStorage.setItem(key, "true");
    else window.localStorage.removeItem(key);
  } catch {
    // When storage is unavailable the choice lasts for this session.
  }
  for (const notify of listeners) notify();
}

function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}

export function useAskingLichess() {
  return useSyncExternalStore(
    subscribe,
    () => asking,
    () => asking,
  );
}

/** Waits until the player rests on a position, so stepping through a game sends few of them. */
export function lookupTablebase(
  game: number,
  revision: number,
  show: (answer: TablebaseAnswer) => void,
) {
  let current = true;
  const timer = setTimeout(() => {
    void takeLichessTurn(async () => {
      if (!current) return;
      const answer = await ask({
        type: "LookupTablebase",
        game,
        revision,
      }).then(
        (response) => response.answer,
        (): TablebaseAnswer => ({
          type: "Refused",
          reason: "Lichess tablebase is unavailable. Try again.",
        }),
      );
      if (current) show(answer);
    });
  }, 300);
  return () => {
    current = false;
    clearTimeout(timer);
  };
}

/** The answer for the position on the board. An answer to an earlier position is never shown. */
export function useTablebase(game: number, revision: number, wanted: boolean) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    game: number;
    revision: number;
    answer: TablebaseAnswer;
  }>();
  // A new attempt asks again for the same position.
  useEffect(() => {
    setResult(undefined);
    if (!wanted) return;
    return lookupTablebase(game, revision, (answer) =>
      setResult({ game, revision, answer }),
    );
  }, [game, revision, wanted, attempt]);
  return {
    answer:
      wanted && result?.game === game && result.revision === revision
        ? result.answer
        : undefined,
    retry: () => setAttempt((count) => count + 1),
  };
}
