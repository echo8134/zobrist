import { BookOpen, ChevronLeft, Columns2, List } from "lucide-react";
import {
  use,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { type App, FaceIdentity, type Game } from "../../component";
import continuations from "../../controls/ContinuationTable.module.css";
import { GameLine } from "../../controls/GameRows";
import { ReferenceGame, referenceResult } from "../../controls/ReferenceGame";
import type { CloudGameRow } from "../../generated/CloudGameRow";
import type { CloudRefusal } from "../../generated/CloudRefusal";
import type { CloudSearchAnswer } from "../../generated/CloudSearchAnswer";
import type { CloudSearchQuery } from "../../generated/CloudSearchQuery";
import { errorText } from "../../ipc";
import styles from "./CloudPane.module.css";
import comparison from "./Comparison.module.css";
import { ReferenceSelect } from "./DatabaseChoices";
import pane from "./DatabasePane.module.css";
import { useDatabases } from "./DatabasesPage";
import { Outcomes } from "./ExplorerPane";
import {
  cloudKey,
  cloudMessages,
  cloudSession,
  cloudSource,
  openCloudGame,
  positionSearch,
  searchCloud,
} from "./positionSearch";

const { moves } = continuations;
const { games, scroll, players, alert } = comparison;
const { tabs, paging, panel, heading, message, refusal, content } = pane;
const { choice } = styles;

type Found = Extract<CloudSearchAnswer, { type: "Found" }>;
type Action = { name: string; run: () => void };

function reconnection(refused: CloudRefusal): Action | undefined {
  if (refused === "Unavailable") return undefined;
  return {
    name: refused === "Expired" ? "Reconnect" : "Retry",
    run: cloudSession.connect,
  };
}

function Refusal({
  refused,
  action,
}: {
  refused: CloudRefusal;
  action?: Action | undefined;
}) {
  return (
    <p className={refusal} role="alert">
      {cloudMessages[refused]}{" "}
      {action && (
        <button type="button" onClick={action.run}>
          {action.name}
        </button>
      )}
    </p>
  );
}

function useCloudSearch<Marker extends HTMLElement>(
  query: CloudSearchQuery,
  show?: (answer: CloudSearchAnswer) => void,
) {
  const marker = useRef<Marker>(null);
  const [answer, setAnswer] = useState<CloudSearchAnswer>();
  const [attempt, setAttempt] = useState(0);
  useEffect(
    () =>
      searchCloud(
        query,
        (next) => {
          setAnswer(next);
          show?.(next);
        },
        // A closing tile stays mounted and inert until its fade ends.
        () => marker.current?.closest("section[inert]") === null,
      ),
    [attempt],
  );
  return {
    marker,
    answer,
    retry() {
      setAnswer(undefined);
      setAttempt(attempt + 1);
    },
  };
}

export function CloudPane({ game, app }: { game: Game; app: App }) {
  const view = positionSearch(use(FaceIdentity));
  const { entries } = useDatabases();
  const session = useSyncExternalStore(
    cloudSession.subscribe,
    cloudSession.current,
  );
  const scope = useSyncExternalStore(view.subscribe, view.cloud);
  const previous = useSyncExternalStore(
    view.subscribe,
    view.previousComparison,
  );
  const [list, setList] = useState(false);
  const [missing, setMissing] = useState(false);
  const {
    id,
    picture: { revision },
  } = game;
  const chosen = scope?.collection;
  const listed = session.type === "Connected" ? session.collections : undefined;
  const collection = listed?.some((entry) => entry.id === chosen)
    ? chosen
    : undefined;
  const revoked = listed && collection === undefined ? chosen : undefined;
  const key = collection && cloudKey(collection);

  useEffect(() => {
    // Choosing this source is the explicit step that may contact the server.
    if (cloudSession.current().type === "Idle") cloudSession.connect();
  }, []);
  useEffect(() => {
    if (revoked === undefined) return;
    view.dropCloud(revoked);
    setMissing(true);
  }, [revoked, view]);
  useEffect(() => {
    // A page number belongs to one position.
    view.turnCloudPage(1);
  }, [view, id, revision]);

  return (
    <section className={panel} aria-label="Zobrist Cloud database">
      <div className={heading}>
        <ReferenceSelect
          entries={entries ?? []}
          view={view}
          value={cloudSource}
        />
        <div className={tabs}>
          <button
            type="button"
            aria-label="Moves"
            title="Moves"
            aria-pressed={!list}
            onClick={() => setList(false)}
          >
            <List size={15} aria-hidden="true" />
            <span>Moves</span>
          </button>
          <button
            type="button"
            aria-label="Games"
            title="Games"
            aria-pressed={list}
            onClick={() => setList(true)}
          >
            <BookOpen size={15} aria-hidden="true" />
            <span>Games</span>
          </button>
          {key && previous?.includes(key) ? (
            <button
              type="button"
              aria-label="Back to comparison"
              title="Back to comparison"
              onClick={() => view.compare(previous)}
            >
              <ChevronLeft size={15} aria-hidden="true" />
              <span>Compare</span>
            </button>
          ) : (
            <button
              type="button"
              aria-label="Compare databases in this tile"
              title="Compare databases"
              onClick={() => {
                view.compare(key ? [key] : []);
                view.requestSources(true);
              }}
            >
              <Columns2 size={15} aria-hidden="true" />
              <span>Compare</span>
            </button>
          )}
        </div>
      </div>
      {session.type === "Refused" ? (
        <Refusal
          refused={session.refusal}
          action={reconnection(session.refusal)}
        />
      ) : session.type !== "Connected" ? (
        <p className={message} role="status">
          Connecting to Zobrist Cloud…
        </p>
      ) : (
        <>
          {session.collections.length > 0 && (
            <div className={heading}>
              <select
                aria-label="Zobrist Cloud collection"
                title="Send this board's position to this collection"
                value={collection ?? ""}
                onChange={(event) => {
                  setMissing(false);
                  view.chooseCloud(event.target.value);
                }}
              >
                {!collection && (
                  <option value="" disabled>
                    Choose collection
                  </option>
                )}
                {session.collections.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          {missing && !collection && <Refusal refused="CollectionMissing" />}
          {collection ? (
            <CloudResults
              key={JSON.stringify([id, revision, collection, scope?.page])}
              game={game}
              app={app}
              query={{
                game: id,
                revision,
                collection,
                page: scope?.page ?? 1,
              }}
              list={list}
              turn={view.turnCloudPage}
            />
          ) : (
            <p className={message} role="status">
              {session.collections.length
                ? "Choose a collection. Zobrist Cloud receives this position when one is selected."
                : "No Zobrist Cloud collections are available."}
            </p>
          )}
        </>
      )}
    </section>
  );
}

function CloudResults({
  game,
  app,
  query,
  list,
  turn,
}: {
  game: Game;
  app: App;
  query: CloudSearchQuery;
  list: boolean;
  turn: (page: number) => void;
}) {
  const { marker, answer, retry } = useCloudSearch<HTMLParagraphElement>(query);
  const [error, setError] = useState("");

  if (!answer)
    return (
      <p ref={marker} className={message} role="status">
        Searching Zobrist Cloud…
      </p>
    );
  if (answer.type === "Refused")
    return (
      <Refusal
        refused={answer.refusal}
        action={
          answer.refusal === "PageMissing"
            ? { name: "First page", run: () => turn(1) }
            : { name: "Retry", run: retry }
        }
      />
    );
  if (!answer.total)
    return (
      <p className={message} role="status">
        No games reach this position.
      </p>
    );
  if (list)
    return <CloudGames app={app} query={query} answer={answer} turn={turn} />;
  return (
    <div className={content}>
      {error && (
        <p className={refusal} role="alert">
          {error}
        </p>
      )}
      <table className={moves} data-explorer aria-label="Zobrist Cloud">
        <caption>
          {answer.total.toLocaleString("en")}{" "}
          {answer.total === 1 ? "game" : "games"}
          <span>
            {answer.moves.length ? "Moves played" : "No continuations"}
          </span>
        </caption>
        <thead>
          <tr>
            <th scope="col">Move</th>
            <th scope="col">Games</th>
            <th scope="col" aria-label="White wins" title="White wins">
              1–0
            </th>
            <th scope="col" aria-label="Draws" title="Draws">
              ½–½
            </th>
            <th scope="col" aria-label="Black wins" title="Black wins">
              0–1
            </th>
          </tr>
        </thead>
        <tbody>
          {answer.moves.map(({ san, play, counts }) => (
            <tr key={san}>
              <td>
                <button
                  type="button"
                  aria-label={`Play ${san}`}
                  disabled={!play}
                  onClick={() => {
                    setError("");
                    if (play)
                      void game
                        .edit({
                          type: "PlayMove",
                          revision: query.revision,
                          ...play,
                        })
                        .catch((reason) => setError(errorText(reason)));
                  }}
                >
                  {san}
                </button>
              </td>
              <td
                style={{
                  backgroundSize: `${(counts.games * 100) / answer.total}% 65%`,
                }}
                title={`${((counts.games * 100) / answer.total).toFixed(1)}% of games at this position`}
              >
                {counts.games.toLocaleString("en")}
              </td>
              <Outcomes counts={counts} />
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CloudGames({
  app,
  query,
  answer,
  turn,
}: {
  app: App;
  query: CloudSearchQuery;
  answer: Found;
  turn: (page: number) => void;
}) {
  const [picked, setPicked] = useState<{ index: number; scroll: boolean }>();
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<CloudRefusal>();
  const focused = useRef<HTMLButtonElement>(null);
  const leave = useRef<(() => void) | undefined>(undefined);
  useLayoutEffect(() => {
    if (!picked) return;
    focused.current?.focus({ preventScroll: true });
    if (picked.scroll)
      focused.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [picked]);
  useEffect(() => () => leave.current?.(), []);

  function open(row: CloudGameRow, background = false) {
    setRefused(undefined);
    leave.current = openCloudGame(
      {
        game: query.game,
        revision: query.revision,
        collection: query.collection,
        number: row.number,
        ply: row.ply,
      },
      (opened) => {
        if (opened.type === "Refused") setRefused(opened.refusal);
        else
          app.openOnBoard({
            game: opened.game,
            picture: opened.picture,
            background:
              background ||
              Boolean(
                document.activeElement?.matches(
                  "input,textarea,[contenteditable=true]",
                ),
              ),
          });
      },
      // A closing tile stays mounted and inert until its fade ends.
      () => focused.current?.closest("section[inert]") === null,
      () => {
        setBusy(false);
      },
    );
    // Replacing an earlier attempt settles it during the call above, so busy is raised only afterwards.
    setBusy(true);
  }

  return (
    <div className={content} data-list="true">
      <div className={paging}>
        <span>
          {answer.total.toLocaleString("en")}{" "}
          {answer.total === 1 ? "game" : "games"} · Page {query.page} of{" "}
          {answer.pages}
        </span>
        {busy && <span role="status">Opening…</span>}
        {answer.pages > 1 && (
          <>
            <button
              type="button"
              disabled={query.page <= 1}
              onClick={() => turn(query.page - 1)}
            >
              Previous
            </button>
            <button
              type="button"
              disabled={query.page >= answer.pages}
              onClick={() => turn(query.page + 1)}
            >
              Next
            </button>
          </>
        )}
      </div>
      {refused && <Refusal refused={refused} />}
      {!answer.games.length ? (
        <p className={message} role="status">
          No games on this page.
        </p>
      ) : (
        <div className={scroll}>
          <table className={games} aria-label="Zobrist Cloud games">
            <thead>
              <tr>
                {["Players", "Result", "Year", "Event"].map((field) => (
                  <th key={field} scope="col">
                    {field}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {answer.games.map((row, index) => {
                const selected = index === (picked?.index ?? 0);
                return (
                  <GameLine
                    key={row.number}
                    row={{
                      selected,
                      select: () => setPicked({ index, scroll: false }),
                    }}
                    open={(background) => open(row, background)}
                  >
                    <td>
                      <ReferenceGame
                        game={{
                          ...row,
                          date: row.year === null ? "" : String(row.year),
                        }}
                        open={() => open(row)}
                        busy={busy}
                        browse={{
                          display: "pair",
                          className: players,
                          focused,
                          selected,
                          step: (offset) => {
                            if (answer.games[index + offset])
                              setPicked({
                                index: index + offset,
                                scroll: true,
                              });
                          },
                        }}
                      />
                    </td>
                    <td>{referenceResult(row.result)}</td>
                    <td>{row.year ?? "–"}</td>
                    <td title={row.event}>{row.event || "–"}</td>
                  </GameLine>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function CloudColumn({
  query,
  total,
  show,
  drop,
}: {
  query: CloudSearchQuery;
  total: number | undefined;
  show: (answer: CloudSearchAnswer) => void;
  drop: () => void;
}) {
  const session = useSyncExternalStore(
    cloudSession.subscribe,
    cloudSession.current,
  );
  const { marker, answer, retry } = useCloudSearch<HTMLDivElement>(query, show);
  const revoked =
    session.type === "Connected" &&
    !session.collections.some(({ id }) => id === query.collection);
  useEffect(() => {
    if (revoked) drop();
  }, [revoked]);
  const refused =
    session.type === "Refused"
      ? session.refusal
      : answer?.type === "Refused"
        ? answer.refusal
        : undefined;
  const action =
    session.type === "Refused"
      ? reconnection(session.refusal)
      : { name: "Retry", run: retry };
  return (
    <div ref={marker} role="status">
      {session.type === "Idle" || session.type === "Connecting" ? (
        "Connecting to Zobrist Cloud…"
      ) : refused ? (
        <>
          <span className={alert}>{cloudMessages[refused]}</span>
          {action && (
            <button type="button" onClick={action.run}>
              {action.name}
            </button>
          )}
        </>
      ) : !answer ? (
        "Searching Zobrist Cloud…"
      ) : total ? (
        `n = ${total.toLocaleString("en")}`
      ) : (
        "No games"
      )}
    </div>
  );
}

export function CloudChoices({
  selected,
  compare,
}: {
  selected: string[];
  compare: (next: string[]) => void;
}) {
  const session = useSyncExternalStore(
    cloudSession.subscribe,
    cloudSession.current,
  );
  if (session.type === "Idle")
    return (
      <p className={choice}>
        <button type="button" onClick={cloudSession.connect}>
          Connect to Zobrist Cloud
        </button>
      </p>
    );
  if (session.type === "Connecting")
    return (
      <p className={choice} role="status">
        Connecting to Zobrist Cloud…
      </p>
    );
  if (session.type === "Refused") {
    const action = reconnection(session.refusal);
    return (
      <p className={choice} role="alert">
        {cloudMessages[session.refusal]}{" "}
        {action && (
          <button type="button" onClick={action.run}>
            {action.name}
          </button>
        )}
      </p>
    );
  }
  if (!session.collections.length)
    return (
      <p className={choice}>No Zobrist Cloud collections are available.</p>
    );
  return session.collections.map(({ id, name }) => {
    const key = cloudKey(id);
    const checked = selected.includes(key);
    return (
      <label key={key} title="Send this position to Zobrist Cloud">
        <input
          type="checkbox"
          checked={checked}
          disabled={checked && selected.length === 1}
          onChange={() =>
            compare(
              checked
                ? selected.filter((other) => other !== key)
                : [...selected, key],
            )
          }
        />
        <span>Cloud · {name}</span>
      </label>
    );
  });
}
