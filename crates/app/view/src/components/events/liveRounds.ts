import { useSyncExternalStore } from "react";
import { type PageApp, takeLichessTurn } from "../../component";
import type { BroadcastEvent } from "../../generated/BroadcastEvent";
import type { BroadcastGame } from "../../generated/BroadcastGame";
import type { BroadcastRound } from "../../generated/BroadcastRound";
import { ask, errorText } from "../../ipc";
import { byRating, type LoadedRound, recentLimit } from "./broadcasts";

export type TopGame = {
  event: BroadcastEvent;
  round: BroadcastRound;
  snapshot: string;
  index: number;
  game: BroadcastGame;
};

type Kept = {
  events: BroadcastEvent[] | undefined;
  /** The rounds read last, the newest first. */
  rounds: readonly LoadedRound[];
};
let kept: Kept = { events: undefined, rounds: [] };
const listeners = new Set<() => void>();

function keep(change: Partial<Kept>) {
  kept = { ...kept, ...change };
  for (const hear of listeners) hear();
}

/** What Lichess answered last, for the overview and every open tournament. */
export function useBroadcasts() {
  return useSyncExternalStore(
    (hear) => {
      listeners.add(hear);
      return () => listeners.delete(hear);
    },
    () => kept,
    () => kept,
  );
}

/** Lichess refuses a position lookup of a board while another request runs. */
function inTurn<T>(request: () => Promise<T>) {
  return new Promise<T>((resolve, reject) => {
    void takeLichessTurn(() => request().then(resolve, reject));
  });
}

let listed: { at: number; events: Promise<BroadcastEvent[]> } | undefined;

/** The tournaments, read once for all pages and lines that show them. */
export function listBroadcasts() {
  if (listed && Date.now() - listed.at < 60_000) return listed.events;
  const events = inTurn(() => ask({ type: "ListBroadcasts" })).then(
    ({ events, error }) => {
      if (error) throw new Error(error);
      keep({ events });
      return events;
    },
  );
  const reading = { at: Date.now(), events };
  listed = reading;
  // The next request asks Lichess again.
  events.catch(() => {
    if (listed === reading) listed = undefined;
  });
  return events;
}

export async function listRounds(eventId: string) {
  const { rounds, error } = await inTurn(() =>
    ask({ type: "ListBroadcastRounds", eventId }),
  );
  if (error) throw new Error(error);
  return rounds;
}

export async function loadRound(eventId: string, round: BroadcastRound) {
  const { snapshot, games, error } = await inTurn(() =>
    ask({ type: "LoadBroadcastRound", roundId: round.id }),
  );
  if (error) throw new Error(error);
  const loaded: LoadedRound = { eventId, round, snapshot, games };
  keep({
    rounds: [
      loaded,
      ...kept.rounds.filter((other) => other.round.id !== round.id),
    ].slice(0, recentLimit),
  });
  return loaded;
}

/** Each round is a large download, and Rust keeps the games of only twelve rounds. */
const comparedRounds = 10;
/** Until then only the rounds of the shown games are read again. */
const compareAgain = 10 * 60_000;

type Compared = LoadedRound & { event: BroadcastEvent };
let compared: { at: number; rounds: ReadonlyMap<string, Compared> } | undefined;

/** The next request asks Lichess again instead of using what is still fresh. */
export function forgetBroadcasts() {
  listed = undefined;
  compared = undefined;
}

function best(rounds: ReadonlyMap<string, Compared>, count: number): TopGame[] {
  return byRating(
    [...rounds.values()].flatMap(({ event, round, snapshot, games }) =>
      games.map((game, index) => ({
        ...game,
        top: { event, round, snapshot, index, game },
      })),
    ),
  )
    .slice(0, count)
    .map(({ top }) => top);
}

/** The highest rated running games of the live tournaments that `wanted` still waits for. */
export async function topGames(
  count: number,
  wanted: () => boolean,
): Promise<TopGame[] | undefined> {
  if (compared && Date.now() - compared.at < compareAgain) {
    const rounds = new Map(compared.rounds);
    const read = new Set<string>();
    for (;;) {
      const top = best(rounds, count);
      const due = top.find(({ event }) => !read.has(event.id));
      if (!due) {
        compared = { ...compared, rounds };
        if (top.length) return top;
        break;
      }
      if (!wanted()) return undefined;
      const { event, round } = due;
      read.add(event.id);
      // Another round takes over from one that fails.
      const again = await loadRound(event.id, round).catch(() => undefined);
      if (again) rounds.set(event.id, { ...again, event });
      else rounds.delete(event.id);
    }
  }
  const rounds = new Map<string, Compared>();
  let problem: unknown;
  const live = (await listBroadcasts()).filter(({ round }) => round.live);
  for (const event of live.slice(0, comparedRounds)) {
    if (!wanted()) return undefined;
    // One unreadable round must not hide the games of the others.
    const loaded = await loadRound(event.id, event.round).catch(
      (cause: unknown) => {
        problem = cause;
      },
    );
    if (loaded) rounds.set(event.id, { ...loaded, event });
  }
  if (rounds.size === 0 && problem) throw problem;
  compared = { at: Date.now(), rounds };
  return best(rounds, count);
}

/** Opens a copy of the game as it was shown. Resolves to the reason when it cannot. */
export async function openGame(
  app: PageApp,
  { snapshot, index }: { snapshot: string; index: number },
  { repertoire = false, background = false } = {},
) {
  const stillHere = app.followSelection();
  try {
    const { opened, error } = await ask({
      type: "OpenBroadcastGame",
      snapshot,
      index,
      repertoire,
    });
    if (!opened) return error ?? "Could not open this game.";
    app.openOnBoard({ ...opened, background: background || !stillHere() });
    return undefined;
  } catch (cause) {
    return errorText(cause);
  }
}
