import { useLayoutEffect, useState } from "react";
import type { CloudAnswer } from "../../generated/CloudAnswer";
import { ask } from "../../ipc";

// All boards share Rust's non-queuing, two-second guard. Wait from completion
// because the view cannot see when the blocking HTTP request actually began.
let available = Promise.resolve();
let nextLookup = 0;
export function lookupPosition(
  game: number,
  revision: number,
  show: (answer: CloudAnswer) => void,
) {
  const controller = new AbortController();
  const { signal } = controller;
  const timer = setTimeout(() => {
    available = available.then(async () => {
      if (signal.aborted) return;
      const delay = nextLookup - performance.now();
      if (delay > 0)
        await new Promise<void>((resolve) => {
          const waiting = setTimeout(resolve, delay);
          signal.addEventListener(
            "abort",
            () => {
              clearTimeout(waiting);
              resolve();
            },
            { once: true },
          );
        });
      if (signal.aborted) return;
      let result: CloudAnswer;
      try {
        const { answer } = await ask({ type: "LookupCloud", game, revision });
        result = answer;
      } catch {
        result = {
          type: "Refused",
          reason: "Lichess Cloud is unavailable. Try again later.",
        };
      }
      nextLookup = performance.now() + 2050;
      if (!signal.aborted) show(result);
    });
  }, 400);
  return () => {
    clearTimeout(timer);
    controller.abort();
  };
}

export function useLichessCloud(
  game: number,
  revision: number,
  enabled: boolean,
) {
  const [result, setResult] = useState<{
    game: number;
    revision: number;
    answer: CloudAnswer;
  }>();
  useLayoutEffect(() => {
    if (!enabled) return;
    setResult(undefined);
    return lookupPosition(game, revision, (answer) =>
      setResult({ game, revision, answer }),
    );
  }, [game, revision, enabled]);
  return enabled && result?.game === game && result.revision === revision
    ? result.answer
    : undefined;
}
