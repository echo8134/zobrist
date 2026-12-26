import { Calendar, ChevronRight, RefreshCw, Search } from "lucide-react";
import { type MouseEvent, use, useState } from "react";
import { type PageApp, PreviewBoard } from "../../component";
import collection from "../../controls/CollectionPage.module.css";
import { FileGroup } from "../../controls/FileGroup";
import start from "../../controls/FilesStart.module.css";
import { GameLine } from "../../controls/GameRows";
import { PageToolbar } from "../../controls/PageToolbar";
import bar from "../../controls/PageToolbar.module.css";
import type { BroadcastEvent } from "../../generated/BroadcastEvent";
import {
  moreBroadcasts,
  recentLimit,
  searchBroadcasts,
  surname,
} from "./broadcasts";
import styles from "./EventsPage.module.css";
import { TopGameCard } from "./LiveGame";
import {
  forgetBroadcasts,
  listBroadcasts,
  loadRound,
  openGame,
  type TopGame,
  topGames,
  useBroadcasts,
} from "./liveRounds";
import { useFollowed, useVisible } from "./useFollowed";

const {
  name,
  searchField,
  body,
  topRow,
  small,
  heading,
  tournaments,
  past,
  results,
  summary,
  eventLink,
  score,
  notice,
  licence,
} = styles;

const { heading: startHeading, card, today, line } = start;
const { trigger } = bar;
const { tree, entryButton } = collection;

/** One large board and three beside it. */
const shownTopGames = 4;

function MoreTopGames({
  games,
  active,
  open,
}: {
  games: readonly TopGame[];
  active: boolean;
  open: (top: TopGame) => void;
}) {
  const Board = use(PreviewBoard);
  return (
    <section aria-label="More top games">
      <h2 className={startHeading}>More top games</h2>
      <div className={`${card} ${today}`}>
        {games.map((top) => {
          const { event, game, index } = top;
          const ratings = [game.whiteElo, game.blackElo]
            .filter(Boolean)
            .join("–");
          const detail = [ratings, event.name].filter(Boolean).join(" · ");
          return (
            <div className={line} key={`${event.id} ${index}`}>
              <div className={small}>
                {Board && active && (
                  <Board
                    fen={game.fen}
                    bottomSide="white"
                    lastMove={game.lastMove}
                  />
                )}
              </div>
              <div>
                <strong>
                  {surname(game.white)} - {surname(game.black)}
                </strong>
                <small title={detail}>{detail}</small>
              </div>
              <button
                type="button"
                className="actionButton"
                aria-label={`Open game · ${game.white} – ${game.black}`}
                onClick={() => open(top)}
              >
                Open game
              </button>
            </div>
          );
        })}
      </div>
    </section>
  );
}

export function EventsPage({
  app,
  active = true,
}: {
  app: PageApp;
  active?: boolean;
}) {
  const { events, rounds: recent } = useBroadcasts();
  const [top, setTop] = useState<TopGame[]>();
  const [search, query] = useState("");
  const [{ queue, after }, scan] = useState<{
    queue: BroadcastEvent[];
    after?: string;
  }>({ queue: [] });
  const [message, tell] = useState("");
  const [revision, refresh] = useState(0);
  const searching = !!search.trim();
  const running = useVisible() && active;
  const live = events?.filter(({ round }) => round.live) ?? [];
  const finished = events?.filter(({ round }) => !round.live) ?? [];
  const next = queue[0];

  const listing = useFollowed(
    running ? `events-${revision}` : undefined,
    listBroadcasts,
    () => undefined,
    120_000,
  );
  const comparing = useFollowed(
    running && !searching ? `top-${revision}` : undefined,
    (wanted) => topGames(shownTopGames, wanted),
    (games) => {
      if (games) setTop(games);
    },
    60_000,
  );
  const scanning = useFollowed(
    running && searching && next ? `scan-${next.round.id}` : undefined,
    async () => next && loadRound(next.id, next.round),
    () =>
      scan((previous) => ({
        queue: previous.queue.slice(1),
        ...(next && { after: next.id }),
      })),
  );

  async function open(
    game: { snapshot: string; index: number },
    background = false,
  ) {
    tell("");
    tell((await openGame(app, game, { background })) ?? "");
  }
  const show =
    ({ id, name }: BroadcastEvent) =>
    ({ ctrlKey, metaKey }: MouseEvent) =>
      app.openDocument(id, name, ctrlKey || metaKey);

  const found = searching ? searchBroadcasts(events ?? [], recent, search) : [];
  const more = moreBroadcasts(events ?? [], recent, after);
  const [first, ...others] = top ?? [];
  const problem =
    listing.problem || scanning.problem || (!searching && comparing.problem);

  return (
    <>
      <PageToolbar name="Events">
        {/* The heading of the page says it to a screen reader. */}
        <strong className={name} aria-hidden="true">
          Events
        </strong>
        <label className={searchField}>
          <Search aria-hidden="true" />
          <input
            type="search"
            aria-label="Event, player or opening"
            placeholder="Event, player or opening"
            value={search}
            onChange={(event) => {
              query(event.target.value);
              scan({ queue: [] });
              tell("");
            }}
          />
        </label>
        <button
          type="button"
          className={trigger}
          disabled={listing.busy || comparing.busy}
          onClick={() => {
            forgetBroadcasts();
            refresh(revision + 1);
          }}
        >
          <RefreshCw aria-hidden="true" />
          Refresh
        </button>
      </PageToolbar>
      <div className={body}>
        {problem}
        {message && (
          <p role="status" className={notice}>
            {message}
          </p>
        )}
        {!events ? (
          !listing.problem && <p role="status">Loading broadcasts…</p>
        ) : searching ? (
          <div className={results}>
            <div className={summary}>
              <span>
                All event names · Players and openings in{" "}
                {recent.length === recentLimit ? "the last " : ""}
                {recent.length} loaded{" "}
                {recent.length === 1 ? "round" : "rounds"}
              </span>
              {next ? (
                <button
                  className="actionButton"
                  type="button"
                  onClick={() =>
                    scan((previous) => ({ ...previous, queue: [] }))
                  }
                >
                  Stop search
                </button>
              ) : (
                more.length > 0 && (
                  <button
                    className="actionButton"
                    type="button"
                    onClick={() =>
                      scan((previous) => ({ ...previous, queue: more }))
                    }
                  >
                    Search {more.length} more{" "}
                    {more.length === 1 ? "event" : "events"}
                  </button>
                )
              )}
            </div>
            {next && !scanning.problem && (
              <p role="status">Searching {next.name}…</p>
            )}
            {!found.length && !next && (
              <p role="status">No matches in these broadcasts.</p>
            )}
            {found.map(({ event, matches }) => (
              <section key={event.id}>
                <button
                  type="button"
                  className={eventLink}
                  onClick={show(event)}
                >
                  {event.name}
                  <ChevronRight aria-hidden="true" />
                </button>
                {matches.map(({ game, snapshot, index, round }) => (
                  <GameLine
                    key={`${snapshot}-${index}`}
                    button={{ title: "Open game", disabled: false }}
                    open={(background) =>
                      void open({ snapshot, index }, background)
                    }
                  >
                    <span>
                      <strong>
                        {game.white} – {game.black}
                      </strong>
                      <small>
                        {[round.name, game.opening || game.eco]
                          .filter(Boolean)
                          .join(" · ")}
                      </small>
                    </span>
                    <span className={score}>
                      {game.result === "*" && round.live ? "Live" : game.result}
                    </span>
                  </GameLine>
                ))}
              </section>
            ))}
          </div>
        ) : (
          <>
            {live.length > 0 &&
              (first ? (
                <div className={topRow}>
                  <TopGameCard
                    name="Top game right now"
                    app={app}
                    active={active}
                    top={first}
                  />
                  {others.length > 0 && (
                    <MoreTopGames
                      games={others}
                      active={active}
                      open={(game) => void open(game)}
                    />
                  )}
                </div>
              ) : (
                comparing.busy && (
                  <p role="status">Looking for the top games…</p>
                )
              ))}
            <section aria-label="Live tournaments">
              <h2 className={heading}>
                Live tournaments {live.length > 0 && <span>{live.length}</span>}
              </h2>
              {live.length > 0 ? (
                <ul className={tournaments}>
                  {live.map((event) => (
                    <li key={event.id}>
                      <button
                        type="button"
                        title={event.name}
                        onClick={show(event)}
                      >
                        <Calendar aria-hidden="true" />
                        <span>{event.name}</span>
                        <small>
                          {[event.round.name, event.location]
                            .filter(Boolean)
                            .join(" · ")}
                        </small>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p role="status">No live broadcasts right now.</p>
              )}
            </section>
            <FileGroup label="Past week" count={finished.length}>
              <ul className={`${tree} ${past}`}>
                {finished.map((event) => (
                  <li key={event.id}>
                    <button
                      type="button"
                      className={entryButton}
                      title={event.name}
                      onClick={show(event)}
                    >
                      <Calendar aria-hidden="true" />
                      <span>{event.name}</span>
                      <small>{event.round.name}</small>
                    </button>
                  </li>
                ))}
              </ul>
            </FileGroup>
          </>
        )}
        <p className={licence}>
          Featured broadcasts from Lichess · CC BY-SA 4.0
        </p>
      </div>
    </>
  );
}
