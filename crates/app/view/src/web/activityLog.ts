import { newTurns } from "../component";
import type { ActivityAnswer, ActivityEvent } from "../controls/activityEvents";
import { type ActivityEntry, ApiError, type Client, message } from "./api";

const MINUTE = 60_000;
const BATCH_ENTRIES = 500;
/** Those of a batch on its way count too. */
const KEPT_ENTRIES = 1000;

function explain(error: unknown): never {
  throw new Error(message(error));
}

/**
 * The log of what a player uses, for one signed-in session. It keeps entries in memory only and
 * drops them with the session, so none can reach another account.
 */
export function activityLog(api: Client) {
  /** Nothing while the server has no log or has not said so yet, null while nobody answered. */
  let answer: ActivityAnswer | null | undefined;
  let recording = false;
  let waiting: ActivityEntry[] = [];
  /** Keeps its ID until the server took it, so that it is never stored twice. */
  let batch: { id: string; entries: ActivityEntry[] } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let sending = Promise.resolve();
  /** A later change makes an answer that is still on its way out of date. */
  let changes = 0;
  const inTurn = newTurns();
  const listeners = new Set<() => void>();

  function show(next: ActivityAnswer | null | undefined) {
    answer = next;
    recording = next?.log === "yes";
    if (!recording) drop();
    for (const notify of listeners) notify();
  }

  function drop() {
    waiting = [];
    batch = undefined;
    clearTimeout(timer);
    timer = undefined;
  }

  function sendIn(delay: number) {
    timer ??= setTimeout(() => {
      timer = undefined;
      sending = send();
    }, delay);
  }

  async function send(last = false) {
    batch ??= {
      id: crypto.randomUUID(),
      entries: waiting.splice(0, BATCH_ENTRIES),
    };
    const { id, entries } = batch;
    const refusal = await api.sendActivity(id, entries, last).then(
      () => undefined,
      (error) => (error instanceof ApiError ? error : new ApiError(0, "")),
    );
    // Dropped while it was on its way.
    if (batch?.id !== id) return;
    const status = refusal?.status ?? 200;
    if (status === 0 || status >= 500) return sendIn(MINUTE);
    if (status === 429) return sendIn((refusal?.retryAfter ?? 3600) * 1000);
    if (status === 401) return stop();
    if (status === 404) return show(undefined);
    if (status === 403) {
      stop();
      return read();
    }
    batch = undefined;
    if (waiting.length) sendIn(MINUTE);
  }

  function stop() {
    recording = false;
    drop();
  }

  async function read() {
    const before = changes;
    const found = await api.activity().catch(() => undefined);
    if (changes === before) show(found);
  }

  return {
    read,
    current: () => answer,
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
    record(event: ActivityEvent) {
      if (!recording) return;
      const last = waiting.at(-1);
      if (
        event.kind === "clicked" &&
        last?.kind === "clicked" &&
        last.button === event.button
      )
        last.count += 1;
      else {
        const time = Math.floor(Date.now() / 1000);
        waiting.push(
          event.kind === "clicked"
            ? { time, ...event, count: 1 }
            : { time, ...event },
        );
        if (waiting.length + (batch?.entries.length ?? 0) > KEPT_ENTRIES)
          waiting.shift();
      }
      // A batch on its way decides itself when the next one may leave.
      if (!batch) sendIn(MINUTE);
    },
    change(next: ActivityAnswer) {
      changes += 1;
      const change = changes;
      // Nothing more is recorded after a no, even if the server cannot store it.
      if (next.log === "no") stop();
      return inTurn(async () => {
        const stored = await api.answerActivity(next).catch(explain);
        if (changes === change) show(stored);
      });
    },
    async forget() {
      drop();
      // A batch that arrives after the deletion would stay.
      await sending;
      await api.forgetActivity().catch(explain);
    },
    /** Sends what waits before the page goes. A batch that is not settled yet keeps its turn. */
    leave() {
      if (batch || !waiting.length) return;
      clearTimeout(timer);
      timer = undefined;
      sending = send(true);
    },
    close() {
      changes += 1;
      stop();
    },
  };
}
