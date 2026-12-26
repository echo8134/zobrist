import { Calendar } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import type { PageApp } from "../../component";
import { StartGame, TodayLine } from "../../controls/FilesStart";
import type { BroadcastEvent } from "../../generated/BroadcastEvent";
import { followBroadcast, surname } from "./broadcasts";
import { listBroadcasts, openGame, type TopGame, topGames } from "./liveRounds";
import { useVisible } from "./useFollowed";

/** The highest rated game of the live tournaments that `wanted` still waits for. */
export async function topGame(wanted: () => boolean) {
  return (await topGames(1, wanted))?.[0];
}

const rated = (name: string, rating: string) =>
  rating ? `${name} (${rating})` : name;

/** A running game on a large board, at the top of Files and of Events. */
export function TopGameCard({
  name,
  app,
  active,
  top,
}: {
  name: string;
  app: PageApp;
  active: boolean;
  top: TopGame;
}) {
  const [problem, report] = useState<string>();
  const { event, round, game } = top;
  return (
    <StartGame
      name={name}
      active={active}
      position={{
        fen: game.fen,
        bottomSide: "white",
        lastMove: game.lastMove,
      }}
      title={`${surname(game.white)} - ${surname(game.black)}`}
      details={[
        `${rated("White", game.whiteElo)}, ${rated("Black", game.blackElo)}`,
        `${event.name}, ${round.name}`,
        game.opening,
        problem ?? "",
      ].filter(Boolean)}
      action="Open game"
      run={async () => {
        report(undefined);
        report(await openGame(app, top));
      }}
    />
  );
}

export function LiveGame({
  app,
  active,
  otherwise,
}: {
  app: PageApp;
  active: boolean;
  otherwise: ReactNode;
}) {
  const running = useVisible() && active;
  const [live, setLive] = useState<TopGame | "none">();
  useEffect(() => {
    if (!running) return;
    return followBroadcast(
      topGame,
      (found) => setLive(found ?? "none"),
      // A short break in the connection keeps the game on the board.
      () => setLive((last) => last ?? "none"),
      30_000,
    );
  }, [running]);
  if (live === "none") return otherwise;
  if (!live) return <p role="status">Looking for a live game…</p>;
  return <TopGameCard name="Live now" app={app} active={active} top={live} />;
}

export function EventsToday({
  app,
  active,
}: {
  app: PageApp;
  active: boolean;
}) {
  const running = useVisible() && active;
  const [events, setEvents] = useState<BroadcastEvent[]>([]);
  useEffect(() => {
    if (!running) return;
    return followBroadcast(
      listBroadcasts,
      (events) => setEvents(events.filter(({ round }) => round.live)),
      // Without a connection there is nothing to watch.
      () => setEvents([]),
      120_000,
    );
  }, [running]);
  const [first, ...others] = events;
  if (!first) return null;
  return (
    <TodayLine
      icon={Calendar}
      tone="red"
      title={
        others.length ? `${events.length} live tournaments` : "Live tournament"
      }
      detail={
        others.length ? `${first.name} and ${others.length} more` : first.name
      }
      action="Watch"
      run={() => app.showPage()}
    />
  );
}
