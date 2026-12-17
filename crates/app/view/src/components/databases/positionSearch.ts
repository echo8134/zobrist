import type { DatabaseComparisonAnswer } from "../../generated/DatabaseComparisonAnswer";
import type { DatabaseComparisonQuery } from "../../generated/DatabaseComparisonQuery";
import type { DatabaseLineAnswer } from "../../generated/DatabaseLineAnswer";
import type { DatabaseLineQuery } from "../../generated/DatabaseLineQuery";
import type { DatabasePositionAnswer } from "../../generated/DatabasePositionAnswer";
import type { DatabasePositionQuery } from "../../generated/DatabasePositionQuery";
import { ask, errorText } from "../../ipc";

const searches = new WeakMap<object, ReturnType<typeof newSearch>>();

export type Years = Pick<DatabasePositionQuery, "since" | "until">;
const allYears: Years = {};

type MoveFilter = Pick<DatabasePositionQuery, "game" | "revision" | "path"> & {
  san: string;
};

export function positionSearch(face: object) {
  let search = searches.get(face);
  if (!search) {
    search = newSearch();
    searches.set(face, search);
  }
  return search;
}

function newSearch() {
  let path: string | undefined;
  let compared: string[] | undefined;
  let previous: string[] | undefined;
  let move: MoveFilter | undefined;
  let ranges: ReadonlyMap<string | undefined, Years> = new Map();
  let sourcesRequested = false;
  const listeners = new Set<() => void>();
  let pending = Promise.resolve();
  function years(source = path) {
    return ranges.get(source) ?? ranges.get(undefined) ?? allYears;
  }
  function setRanges(next: typeof ranges) {
    if (ranges === next) return;
    if (move && next.get(move.path) !== ranges.get(move.path)) move = undefined;
    ranges = next;
    for (const notify of listeners) notify();
  }
  // Each face can have one scan running, even if a different board now shows it.
  function enqueue<Answer>(
    request: () => Promise<{ answer: Answer }>,
    show: (answer: Answer | { type: "Refused"; reason: string }) => void,
  ) {
    let current = true;
    pending = pending.then(async () => {
      if (!current) return;
      try {
        const { answer } = await request();
        if (current) show(answer);
      } catch (error) {
        if (current) show({ type: "Refused", reason: errorText(error) });
      }
    });
    return () => {
      current = false;
    };
  }
  return {
    checkLine(
      query: DatabaseLineQuery,
      show: (answer: DatabaseLineAnswer) => void,
    ) {
      return enqueue<DatabaseLineAnswer>(
        () => ask({ type: "CheckDatabaseLine", ...query }),
        show,
      );
    },
    search(
      query: DatabasePositionQuery,
      show: (answer: DatabasePositionAnswer) => void,
    ) {
      return enqueue<DatabasePositionAnswer>(
        () => ask({ type: "SearchDatabasePosition", ...query }),
        show,
      );
    },
    lookup(
      query: DatabaseComparisonQuery,
      show: (answer: DatabaseComparisonAnswer) => void,
    ) {
      return enqueue<DatabaseComparisonAnswer>(
        () => ask({ type: "CompareDatabasePosition", ...query }),
        show,
      );
    },
    sourcesRequested: () => sourcesRequested,
    requestSources(next: boolean) {
      if (next === sourcesRequested) return;
      sourcesRequested = next;
      for (const notify of listeners) notify();
    },
    moveAt(game: number, revision: number) {
      return move?.game === game && move.revision === revision
        ? move
        : undefined;
    },
    filterMove(next: MoveFilter | undefined) {
      move = next;
      if (next) path = next.path;
      for (const notify of listeners) notify();
    },
    previousComparison: () => previous,
    comparing: () => compared,
    compare(next: string[] | undefined) {
      if (next === compared) return;
      if (!next && compared?.length) {
        previous = compared;
        if (!path || !compared.includes(path)) path = compared[0];
      }
      compared =
        next?.length === 0 && path && previous?.includes(path)
          ? previous
          : next;
      if (move && compared && !compared.includes(move.path)) move = undefined;
      for (const notify of listeners) notify();
    },
    years,
    ranges: () => ranges,
    setRanges,
    filterYears(next: Years, sources = [path]) {
      const updated = new Map(ranges);
      for (const source of sources) {
        const { since, until } = years(source);
        if (next.since !== since || next.until !== until)
          updated.set(source, next);
      }
      setRanges(updated);
    },
    selected: () => path,
    select(next: string | undefined) {
      if (path === next) return;
      path = next;
      for (const notify of listeners) notify();
    },
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
  };
}
