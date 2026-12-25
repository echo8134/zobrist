import { playerSearch, searchText } from "../../controls/searchText";
import type { BroadcastEvent } from "../../generated/BroadcastEvent";
import type { BroadcastGame } from "../../generated/BroadcastGame";
import type { BroadcastRound } from "../../generated/BroadcastRound";
import { errorText } from "../../ipc";

export type LoadedRound = {
  eventId: string;
  round: BroadcastRound;
  snapshot: string;
  games: BroadcastGame[];
};

/** Finds a player whatever the order of the words, but takes an opening as written. */
export function gameMatches(text: string) {
  const query = searchText(text.trim());
  const isPlayer = playerSearch(text.trim());
  return (game: BroadcastGame) =>
    [game.white, game.black].some(isPlayer) ||
    [game.eco, game.opening].some((field) => searchText(field).includes(query));
}

export function searchBroadcasts(
  events: readonly BroadcastEvent[],
  recent: readonly LoadedRound[],
  text: string,
) {
  const query = searchText(text.trim());
  const isFound = gameMatches(text);
  return events.flatMap((event) => {
    const matches = recent.flatMap(({ eventId, round, snapshot, games }) =>
      eventId !== event.id
        ? []
        : games.flatMap((game, index) =>
            isFound(game) ? [{ game, round, snapshot, index }] : [],
          ),
    );
    return matches.length || searchText(event.name).includes(query)
      ? [{ event, matches }]
      : [];
  });
}

/** Reads now and again after each interval. `read` can ask whether its answer is still wanted. */
export function followBroadcast<T>(
  read: (wanted: () => boolean) => Promise<T>,
  receive: (value: T) => void,
  failed: (message: string) => void,
  interval?: number,
) {
  let current = true;
  async function poll() {
    try {
      const value = await read(() => current);
      if (current) receive(value);
    } catch (error) {
      if (current) failed(errorText(error));
    }
    if (current && interval) timer = setTimeout(poll, interval);
  }
  let timer = setTimeout(poll, 0);
  return () => {
    current = false;
    clearTimeout(timer);
  };
}

export const recentLimit = 10;
export function moreBroadcasts(
  events: readonly BroadcastEvent[],
  recent: readonly LoadedRound[],
  after: string | undefined,
) {
  return events
    .slice(events.findIndex((item) => item.id === after) + 1)
    .filter(
      (item) => !recent.some((loaded) => loaded.round.id === item.round.id),
    )
    .slice(0, 3);
}

type Rated = Pick<BroadcastGame, "result" | "whiteElo" | "blackElo" | "engine">;

/**
 * The running games by average rating, the highest first. An unrated player counts as zero.
 * Engines are rated far above people, so their games count only without one between people.
 */
export function byRating<T extends Rated>(games: readonly T[]) {
  const rating = (game: T) =>
    (Number.parseInt(game.whiteElo, 10) || 0) +
    (Number.parseInt(game.blackElo, 10) || 0);
  const running = games.filter((game) => game.result === "*");
  const people = running.filter((game) => !game.engine);
  return (people.length ? people : running).toSorted(
    (left, right) => rating(right) - rating(left),
  );
}

export const surname = (name: string) => name.split(",")[0] ?? name;
