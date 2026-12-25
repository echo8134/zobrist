import { BookOpen, Database, PanelRight, RefreshCw } from "lucide-react";
import { type ReactNode, use, useEffect, useState } from "react";
import { type PageApp, PreviewBoard } from "../../component";
import files from "../../controls/CollectionPage.module.css";
import documents from "../../controls/DocumentPage.module.css";
import { columnRoom } from "../../controls/GameColumns";
import { GameBrowser } from "../../controls/GamePreview";
import {
  copyRows,
  type GameColumn,
  GameRows,
  type GameSelection,
} from "../../controls/GameRows";
import { ToolbarMenu } from "../../controls/PageToolbar";
import type { BroadcastGame } from "../../generated/BroadcastGame";
import type { BroadcastRound } from "../../generated/BroadcastRound";
import type { GameRow } from "../../generated/GameRow";
import type { Side } from "../../generated/Side";
import { errorText } from "../../ipc";
import { gameMatches, type LoadedRound } from "./broadcasts";
import styles from "./EventsPage.module.css";
import {
  forgetBroadcasts,
  listBroadcasts,
  listRounds,
  loadRound,
  openGame,
  useBroadcasts,
} from "./liveRounds";
import { Player, RoundBoards } from "./RoundBoards";
import { SaveGames, type SaveTarget } from "./SaveGames";
import { useFollowed, useVisible } from "./useFollowed";

const { list, numberColumn, resultColumn } = files;
const {
  document: documentPage,
  bar,
  title,
  total,
  divider,
  views,
  trigger,
  find,
  table,
  tableWidth,
  message: messageLine,
} = documents;
const { wall, licence, shownGame, choices, inBook, rating, clocks } = styles;

const headings: readonly [GameColumn, string, (string | undefined)?][] = [
  ["white", "White"],
  ["whiteElo", "Elo", rating],
  ["black", "Black"],
  ["blackElo", "Elo", rating],
  ["result", "Result", resultColumn],
  // A broadcast shows one tournament, so its opening stands where other lists name the event.
  ["event", "Opening"],
];
const columns = headings.map(([key]) => key);

function rowOf(game: BroadcastGame, number: number): GameRow {
  return {
    number,
    white: game.white,
    whiteElo: game.whiteElo || "–",
    black: game.black,
    blackElo: game.blackElo || "–",
    result: game.result === "*" ? "Live" : game.result,
    date: "–",
    event: game.opening || game.eco || "–",
  };
}

const names = (game: BroadcastGame) => `${game.white} – ${game.black}`;

function ShownGame({
  game,
  bottomSide,
  children,
}: {
  game: BroadcastGame;
  bottomSide: Side;
  children: ReactNode;
}) {
  const Board = use(PreviewBoard);
  return (
    <div className={shownGame}>
      <Player game={game} side={bottomSide === "white" ? "black" : "white"} />
      {Board && (
        <Board
          fen={game.fen}
          lastMove={game.lastMove}
          bottomSide={bottomSide}
        />
      )}
      <Player game={game} side={bottomSide} />
      {game.opening && <p>{game.opening}</p>}
      <div className={choices}>{children}</div>
    </div>
  );
}

/** One tournament in a tab of its own, laid out like an open database. */
export function BroadcastDocument({
  id,
  app,
  visible,
  selectBeforeOpen,
}: {
  id: string;
  app: PageApp;
  visible: boolean;
  selectBeforeOpen: boolean;
}) {
  const running = useVisible() && visible;
  const { events, rounds: recent } = useBroadcasts();
  const listed = events?.find((item) => item.id === id);
  // A tournament can leave the list of Lichess while its tab is open.
  const [event, setEvent] = useState(listed);
  if (listed && listed !== event) setEvent(listed);
  const [schedule, setSchedule] = useState<BroadcastRound[]>([]);
  const [chosen, chooseRound] = useState<string>();
  const [shown, setShown] = useState<LoadedRound>();
  const [view, setView] = useState<"List" | "Boards">("List");
  const [search, setSearch] = useState("");
  const [picked, pick] = useState<{
    round: string;
    selection: GameSelection;
  }>();
  const [previewHidden, hidePreview] = useState(false);
  const [target, save] = useState<SaveTarget>();
  const [message, tell] = useState("");
  const [revision, refresh] = useState(0);

  const rounds = event
    ? [...schedule.filter((item) => item.id !== event.round.id), event.round]
    : [];
  const round = rounds.find((item) => item.id === chosen) ?? event?.round;
  const loaded =
    shown?.round.id === round?.id
      ? shown
      : recent.find((item) => item.round.id === round?.id);

  const listing = useFollowed(
    running ? `events-${revision}` : undefined,
    listBroadcasts,
    () => undefined,
    120_000,
  );
  const scheduling = useFollowed(
    running && event ? `${event.round.id}-${revision}` : undefined,
    () => listRounds(id),
    setSchedule,
  );
  const reading = useFollowed(
    // The window for saving names the games as they were when it opened.
    running && round && !(target && round.live)
      ? `${round.id}-${revision}`
      : undefined,
    async () => (round ? loadRound(id, round) : undefined),
    setShown,
    round?.live ? 30_000 : undefined,
  );
  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(() => tell(""), 6000);
    return () => window.clearTimeout(timer);
  }, [message]);

  if (!event || !round)
    return (
      <div className={documentPage}>
        <div className={messageLine}>
          {listing.problem || (
            <p role="status">
              {events
                ? "Lichess no longer lists this tournament."
                : "Loading tournament…"}
            </p>
          )}
        </div>
      </div>
    );

  const games = loaded?.games ?? [];
  const matches = search.trim() ? gameMatches(search) : () => true;
  const found = games.filter(matches);
  const rows = games.flatMap((game, index) =>
    matches(game) ? [rowOf(game, index + 1)] : [],
  );
  const selection = picked?.round === round.id ? picked.selection : undefined;
  const previewed =
    rows.find((row) => row.number === selection?.current) ?? rows[0];
  const preview = previewed && games[previewed.number - 1];

  async function open(
    game: BroadcastGame,
    repertoire = false,
    background = false,
  ) {
    if (!loaded) return;
    tell("");
    const { snapshot } = loaded;
    tell(
      (await openGame(
        app,
        { snapshot, index: loaded.games.indexOf(game) },
        { repertoire, background },
      )) ?? "",
    );
  }
  function saveGame(game: BroadcastGame) {
    if (loaded && round)
      save({
        snapshot: loaded.snapshot,
        index: loaded.games.indexOf(game),
        title: `${names(game)} · ${round.name}`,
      });
  }

  return (
    <section className={documentPage} aria-label="Tournament">
      <div role="toolbar" aria-label="Tournament" className={bar}>
        <h2 className={title} title={event.name}>
          {event.name}
        </h2>
        {loaded && (
          <span className={total}>
            {games.length === 1 ? "1 game" : `${games.length} games`}
          </span>
        )}
        <span className={divider} />
        <ToolbarMenu
          name="Round"
          current={round.live ? `${round.name} · Live` : round.name}
          entries={rounds.map((item) => ({
            name: item.live ? `${item.name} · Live` : item.name,
            checked: item.id === round.id,
            disabled: false,
            run: () => {
              chooseRound(item.id);
              tell("");
            },
          }))}
        />
        <span className={divider} />
        <fieldset className={views} aria-label="View">
          {(["List", "Boards"] as const).map((name) => (
            <button
              key={name}
              type="button"
              className={trigger}
              aria-pressed={view === name}
              onClick={() => setView(name)}
            >
              {name}
            </button>
          ))}
        </fieldset>
        <span className={divider} />
        <button
          type="button"
          className={trigger}
          disabled={!games.length}
          title="Save round to database"
          onClick={() => {
            if (loaded)
              save({
                snapshot: loaded.snapshot,
                index: null,
                title: `${event.name} · ${round.name} · ${games.length} games`,
              });
          }}
        >
          <Database aria-hidden="true" />
          Save round…
        </button>
        <span role="status" title={message}>
          {message}
        </span>
        <input
          className={find}
          type="search"
          aria-label="Player or opening"
          placeholder="Player or opening"
          value={search}
          onChange={(change) => setSearch(change.target.value)}
        />
        <button
          type="button"
          className={trigger}
          disabled={listing.busy || reading.busy}
          onClick={() => {
            forgetBroadcasts();
            refresh(revision + 1);
          }}
        >
          <RefreshCw aria-hidden="true" />
          Refresh
        </button>
        {view === "List" && (
          <button
            type="button"
            className={trigger}
            aria-label="Show preview"
            title={previewHidden ? "Show preview" : "Hide preview"}
            aria-pressed={!previewHidden}
            onClick={() => hidePreview(!previewHidden)}
          >
            <PanelRight aria-hidden="true" />
          </button>
        )}
      </div>
      {listing.problem || scheduling.problem || reading.problem}
      {!loaded ? (
        <p role="status" className={messageLine}>
          {!reading.problem && "Loading games…"}
        </p>
      ) : !games.length ? (
        <p role="status" className={messageLine}>
          No games have started in this round.
        </p>
      ) : !rows.length ? (
        <p role="status" className={messageLine}>
          No game in this round matches.
        </p>
      ) : view === "Boards" ? (
        <div className={wall}>
          <RoundBoards
            key={`${round.id} ${search}`}
            active={visible}
            games={found}
            open={(game, repertoire, background) =>
              void open(game, repertoire, background)
            }
            save={saveGame}
          />
        </div>
      ) : (
        <GameBrowser
          game={
            !previewHidden && preview
              ? { number: previewed.number, title: names(preview) }
              : undefined
          }
          ready
          onClose={() => hidePreview(true)}
          preview={(bottomSide) =>
            visible &&
            preview && (
              <ShownGame game={preview} bottomSide={bottomSide}>
                <button
                  type="button"
                  className="actionButton mainButton"
                  onClick={() => void open(preview)}
                >
                  Open game
                </button>
                {preview.repertoire && (
                  <button
                    type="button"
                    className="actionButton"
                    onClick={() => void open(preview, true)}
                  >
                    <BookOpen aria-hidden="true" />
                    Your repertoire · {preview.repertoire}
                  </button>
                )}
                <button
                  type="button"
                  className="actionButton"
                  onClick={() => saveGame(preview)}
                >
                  <Database aria-hidden="true" />
                  Save to database…
                </button>
              </ShownGame>
            )
          }
        >
          <div className={tableWidth}>
            <div className={table}>
              <table
                className={list}
                aria-label="Games of the round"
                style={columnRoom(columns.length + 1)}
              >
                <thead>
                  <tr>
                    <th scope="col" className={numberColumn}>
                      #
                    </th>
                    {headings.map(([key, name, width]) => (
                      <th key={key} scope="col" className={width}>
                        {name}
                      </th>
                    ))}
                    <th scope="col" className={clocks}>
                      Clocks
                    </th>
                  </tr>
                </thead>
                <GameRows
                  selectBeforeOpen={selectBeforeOpen}
                  rows={rows}
                  columns={columns}
                  renderLast={(row, text) =>
                    games[row.number - 1]?.repertoire ? (
                      <span
                        className={inBook}
                        title={`In your repertoire · ${text}`}
                      >
                        <BookOpen aria-label="In your repertoire" />
                        {text}
                      </span>
                    ) : (
                      <span title={text}>{text}</span>
                    )
                  }
                  lastColumn={(number) => {
                    const game = games[number - 1];
                    return game?.result === "*" && game.whiteClock
                      ? `${game.whiteClock} – ${game.blackClock}`
                      : "";
                  }}
                  open={(number, background) => {
                    const game = games[number - 1];
                    if (game) void open(game, false, background);
                  }}
                  browse={{
                    selection,
                    select: (next) =>
                      pick({ round: round.id, selection: next }),
                    copy: (number) => {
                      const numbers = selection?.numbers.has(number)
                        ? selection.numbers
                        : new Set([number]);
                      void copyRows(
                        rows.filter((row) => numbers.has(row.number)),
                        columns,
                      ).then(tell, (cause) => tell(errorText(cause)));
                    },
                    boards: (number) => {
                      const game = games[number - 1];
                      if (!game) return [];
                      return [
                        ...(game.repertoire
                          ? [
                              {
                                name: `Open at your repertoire · ${game.repertoire}`,
                                disabled: false,
                                run: () => void open(game, true),
                              },
                            ]
                          : []),
                        {
                          name: "Save game to database…",
                          disabled: false,
                          run: () => saveGame(game),
                        },
                      ];
                    },
                    showPreview: () => hidePreview(false),
                  }}
                />
              </table>
            </div>
          </div>
        </GameBrowser>
      )}
      <p className={licence}>
        {[
          event.location,
          event.timeControl,
          round.startsAt &&
            new Date(round.startsAt).toLocaleDateString(undefined, {
              day: "numeric",
              month: "short",
            }),
          "Broadcast from Lichess",
          "CC BY-SA 4.0",
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
      {target && (
        <SaveGames
          app={app}
          target={target}
          close={(message) => {
            save(undefined);
            if (message) tell(message);
          }}
        />
      )}
    </section>
  );
}
