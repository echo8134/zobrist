import type { BroadcastEvent } from "../../generated/BroadcastEvent";
import type { BroadcastGame } from "../../generated/BroadcastGame";
import type { BroadcastRound } from "../../generated/BroadcastRound";
import { errorText } from "../../ipc";

export type Selection =
  | "Live"
  | "Past week"
  | { eventId: string; roundId?: string };
export type LoadedRound = {
  eventId: string;
  round: BroadcastRound;
  snapshot: string;
  games: BroadcastGame[];
};

export function selectBroadcast(
  events: BroadcastEvent[],
  selection: Selection,
) {
  const selected =
    typeof selection === "string"
      ? undefined
      : events.find((event) => event.id === selection.eventId);
  const live = selected?.round.live ?? selection !== "Past week";
  const tabs = events.filter((event) => event.round.live === live);
  return { live, tabs, event: selected ?? tabs[0] };
}

function searchable(text: string) {
  return text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").trim();
}

export function searchBroadcasts(
  events: BroadcastEvent[],
  recent: LoadedRound[],
  text: string,
) {
  const query = searchable(text);
  return events.flatMap((event) => {
    const matches = recent.flatMap(({ eventId, round, snapshot, games }) =>
      eventId !== event.id
        ? []
        : games.flatMap((game, index) =>
            [game.white, game.black, game.eco, game.opening].some((field) =>
              searchable(field).includes(query),
            )
              ? [{ game, round, snapshot, index }]
              : [],
          ),
    );
    return matches.length || searchable(event.name).includes(query)
      ? [{ event, matches }]
      : [];
  });
}

// Wait for each response before scheduling the next poll. Closing a tab or
// switching rounds also retires a request already on its way.
export function followBroadcast<T>(
  read: () => Promise<T>,
  receive: (value: T) => void,
  failed: (message: string) => void,
  interval?: number,
) {
  let current = true;
  async function poll() {
    try {
      const value = await read();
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
  events: BroadcastEvent[],
  recent: LoadedRound[],
  after: string | undefined,
) {
  return events
    .slice(events.findIndex((item) => item.id === after) + 1)
    .filter(
      (item) => !recent.some((loaded) => loaded.round.id === item.round.id),
    )
    .slice(0, 3);
}
