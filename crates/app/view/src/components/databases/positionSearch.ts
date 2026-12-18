import type { DatabaseComparisonAnswer } from "../../generated/DatabaseComparisonAnswer";
import type { DatabaseComparisonQuery } from "../../generated/DatabaseComparisonQuery";
import type { DatabaseLineAnswer } from "../../generated/DatabaseLineAnswer";
import type { DatabaseLineQuery } from "../../generated/DatabaseLineQuery";
import type { DatabasePositionAnswer } from "../../generated/DatabasePositionAnswer";
import type { DatabasePositionQuery } from "../../generated/DatabasePositionQuery";
import type { ExplorerAnswer } from "../../generated/ExplorerAnswer";
import type { ExplorerDatabase } from "../../generated/ExplorerDatabase";
import type { ExplorerQuery } from "../../generated/ExplorerQuery";
import { ask, errorText } from "../../ipc";

const searches = new WeakMap<object, ReturnType<typeof newSearch>>();

export type Years = Pick<DatabasePositionQuery, "since" | "until">;
const allYears: Years = {};

export const explorerSources = [
  "Masters",
  "Online",
] as const satisfies readonly ExplorerDatabase[];

export function explorerKey(source: ExplorerDatabase) {
  return `lichess:${source}`;
}
export function explorerAt(key: string) {
  return explorerSources.find((source) => explorerKey(source) === key);
}

export type OnlineFilters = Omit<ExplorerQuery, "game" | "revision" | "source">;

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

function requestQueue() {
  let pending = Promise.resolve();
  return function enqueue<Answer>(
    request: () => Promise<{ answer: Answer }>,
    show: (answer: Answer | { type: "Refused"; reason: string }) => void,
    active: () => boolean = () => true,
  ) {
    let current = true;
    pending = pending.then(async () => {
      if (!current || !active()) return;
      try {
        const { answer } = await request();
        if (current && active()) show(answer);
      } catch (error) {
        if (current && active())
          show({ type: "Refused", reason: errorText(error) });
      }
    });
    return () => {
      current = false;
    };
  };
}

// All explorer tiles share the site's single connection slot.
const enqueueExplorer = requestQueue();

export function explore(
  query: ExplorerQuery,
  show: (answer: ExplorerAnswer) => void,
  active?: () => boolean,
) {
  let leave: (() => void) | undefined;
  const timer = setTimeout(() => {
    leave = enqueueExplorer<ExplorerAnswer>(
      () => ask({ type: "LookupExplorer", ...query }),
      show,
      active,
    );
  }, 350);
  return () => {
    clearTimeout(timer);
    leave?.();
  };
}

function newSearch() {
  let online: OnlineFilters = {};
  let path: string | undefined;
  let compared: string[] | undefined;
  let previous: string[] | undefined;
  let move: MoveFilter | undefined;
  let ranges: ReadonlyMap<string | undefined, Years> = new Map();
  let sourcesRequested = false;
  const listeners = new Set<() => void>();
  let explorer: ExplorerDatabase | undefined;
  function years(source = path) {
    if (source && explorerAt(source)) return ranges.get(source) ?? allYears;
    return ranges.get(source) ?? ranges.get(undefined) ?? allYears;
  }
  function setRanges(next: typeof ranges) {
    if (ranges === next) return;
    if (move && next.get(move.path) !== ranges.get(move.path)) move = undefined;
    ranges = next;
    for (const notify of listeners) notify();
  }
  // A local scan can outlive the board currently showing this face.
  const enqueue = requestQueue();
  return {
    online: () => online,
    filterOnline(next: OnlineFilters) {
      online = next;
      for (const notify of listeners) notify();
    },
    explorer: () => explorer,
    setExplorer(source: ExplorerDatabase) {
      if (compared?.length) previous = compared;
      compared = undefined;
      move = undefined;
      explorer = source;
      for (const notify of listeners) notify();
    },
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
      if (next) explorer = undefined;
      if (!next && compared?.length) {
        previous = compared;
        if (!path || !compared.includes(path))
          path = compared.find((entry) => !explorerAt(entry));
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
      if (path === next && !explorer) return;
      explorer = undefined;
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
