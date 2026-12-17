import { BookOpen, ChevronLeft, Columns2, Database, List } from "lucide-react";
import { use, useEffect, useState, useSyncExternalStore } from "react";
import {
  type App,
  type DatabaseControls,
  FaceIdentity,
  type Game,
} from "../../component";
import { ToolbarButton } from "../../controls/ToolbarButton";
import type { DatabasePositionAnswer } from "../../generated/DatabasePositionAnswer";
import type { DatabasePositionQuery } from "../../generated/DatabasePositionQuery";
import { errorText } from "../../ipc";
import { Comparison, MatchingGames } from "./Comparison";
import { pageSize } from "./DatabaseGames";
import styles from "./DatabasePane.module.css";
import { loadDatabases, openPositionGame, useDatabases } from "./DatabasesPage";
import { ExplorerPane, explorerSources } from "./ExplorerPane";
import { LineCheck } from "./LineCheck";
import { positionSearch, type Years } from "./positionSearch";
import { YearFilter } from "./YearFilter";

const {
  panel,
  heading,
  tabs,
  content,
  message,
  refusal,
  moves,
  paging,
  frequency,
  track,
} = styles;
type Tab = "Moves" | "Games";

export function DatabaseTools({
  comparisonTarget,
  showComparison,
  closeComparison: closeTile,
  addReference,
}: DatabaseControls) {
  const { entries, error } = useDatabases(false);
  const target = comparisonTarget && positionSearch(comparisonTarget);
  const comparing = useSyncExternalStore(
    target?.subscribe ?? idle,
    target?.comparing ?? inactive,
  );
  const closeComparison = comparing ? closeTile : undefined;
  return (
    <ToolbarButton
      icon={Database}
      label={closeComparison ? "Close comparison" : "Compare"}
      title={
        closeComparison
          ? "Close database comparison"
          : "Compare databases at this position"
      }
      active={Boolean(closeComparison)}
      run={closeComparison ?? showComparison}
      optionsLabel="Database options"
      onOpen={loadDatabases}
      entries={[
        {
          name: "Choose comparison sources…",
          disabled: !showComparison || !entries?.length,
          run: () => {
            const target = showComparison?.();
            if (target) positionSearch(target).requestSources(true);
          },
        },
        { separator: "explorer" },
        ...explorerSources.map((source) => ({
          name: `Lichess ${source}`,
          disabled: !addReference,
          run: () => {
            const target = addReference?.();
            if (target) positionSearch(target).setExplorer(source);
          },
        })),
        { separator: "references" },
        ...(entries?.length
          ? entries.map(({ name, path }) => ({
              name:
                entries.some(
                  (other) => other.name === name && other.path !== path,
                ) ||
                explorerSources.some(
                  (source) =>
                    `Lichess ${source}` === name.replace(/\.zobrist$/i, ""),
                )
                  ? path
                  : name.replace(/\.zobrist$/i, ""),
              disabled: !addReference,
              run: () => {
                const target = addReference?.();
                if (!target) return;
                const view = positionSearch(target);
                view.compare(undefined);
                view.select(path);
              },
            }))
          : [
              {
                name:
                  error?.message ??
                  (entries
                    ? "Add a collection in Files"
                    : "Loading databases…"),
                disabled: true,
                run: () => {},
              },
            ]),
      ]}
    />
  );
}

const idle = () => () => {};
const inactive = () => undefined;

export function DatabasePane({ game, app }: { game: Game; app: App }) {
  const view = positionSearch(use(FaceIdentity));
  const source = useSyncExternalStore(view.subscribe, view.explorer);
  if (source)
    return (
      <ExplorerPane game={game} source={source} select={view.setExplorer} />
    );
  return <LocalPane game={game} app={app} />;
}

function LocalPane({ game, app }: { game: Game; app: App }) {
  const { entries, error, versions } = useDatabases();
  const face = use(FaceIdentity);
  const {
    search,
    checkLine,
    select,
    selected,
    subscribe,
    compare,
    comparing,
    previousComparison,
    moveAt,
    years,
    filterYears,
  } = positionSearch(face);
  const range = useSyncExternalStore(subscribe, years);
  const paths = useSyncExternalStore(subscribe, comparing);
  const path = useSyncExternalStore(subscribe, selected);
  const previous = useSyncExternalStore(subscribe, previousComparison);
  const move = useSyncExternalStore(subscribe, () =>
    moveAt(game.id, game.picture.revision),
  );
  const [chosenTab, setTab] = useState<Tab>();
  const source = entries?.find((entry) => entry.path === path) ?? entries?.[0];
  useEffect(() => {
    if (entries) select(source?.path);
  }, [entries, select, source]);
  if (!entries || !source) {
    return (
      <section className={panel} aria-label="Databases">
        <h2>Databases</h2>
        <p className={error ? refusal : message} role="status">
          {error?.message ??
            (entries
              ? "Add a collection or import a PGN in Files."
              : "Loading collections…")}
        </p>
      </section>
    );
  }
  if (paths) {
    if (chosenTab) setTab(undefined);
    return (
      <Comparison
        game={game}
        app={app}
        entries={entries}
        paths={paths}
        reference={source.path}
        selection={move}
      />
    );
  }
  const {
    id,
    picture: { revision },
  } = game;
  const san = move?.path === source.path ? move.san : null;
  const tab = chosenTab ?? (san ? "Games" : "Moves");
  return (
    <section className={panel} aria-label="Databases">
      <div className={heading}>
        <select
          aria-label="Reference database"
          value={source.path}
          title={source.path}
          onChange={(event) => select(event.target.value)}
        >
          {entries.map(({ name, path }) => (
            <option key={path} value={path} title={path}>
              {entries.some(
                (other) => other.name === name && other.path !== path,
              )
                ? path
                : name}
            </option>
          ))}
        </select>
        <div className={tabs}>
          {(["Moves", "Games"] as const).map((name) => (
            <button
              type="button"
              key={name}
              title={name}
              aria-label={name}
              aria-pressed={tab === name}
              onClick={() => setTab(name)}
            >
              {name === "Moves" ? (
                <List size={15} aria-hidden="true" />
              ) : (
                <BookOpen size={15} aria-hidden="true" />
              )}
              <span>{name}</span>
            </button>
          ))}
          <YearFilter
            range={range}
            apply={(next) => filterYears(next, [source.path])}
          />
          {previous && entries.some(({ path }) => previous.includes(path)) && (
            <button
              type="button"
              onClick={() => compare(previous)}
              aria-label="Back to comparison"
              title="Back to comparison"
            >
              <ChevronLeft size={15} aria-hidden="true" />
              <span>Back to Compare</span>
            </button>
          )}
          {!previous?.includes(source.path) && (
            <button
              type="button"
              onClick={() => compare([])}
              aria-label="Compare databases in this tile"
              title="Compare collections at this position"
            >
              <Columns2 size={15} aria-hidden="true" />
              <span>Compare</span>
            </button>
          )}
        </div>
      </div>
      <div className={content} data-list={tab === "Games"}>
        {range.since === undefined && range.until === undefined && (
          <LineCheck
            key={JSON.stringify([
              id,
              revision,
              game.picture.editRevision,
              source.path,
              versions.get(source.path),
            ])}
            query={{
              game: id,
              revision,
              editRevision: game.picture.editRevision,
              path: source.path,
            }}
            source={
              entries.some(
                (other) =>
                  other.name === source.name && other.path !== source.path,
              )
                ? source.path
                : source.name
            }
            hasMove={game.picture.place.length > 0}
            check={checkLine}
          />
        )}
        <Results
          key={JSON.stringify([id, revision, source.path, range])}
          refresh={versions.get(source.path) ?? 0}
          position={{ game: id, revision, path: source.path, san, ...range }}
          game={game}
          search={search}
          tab={tab}
          showGames={() => setTab("Games")}
          onOpened={app.openOnBoard}
        />
      </div>
    </section>
  );
}

type Props = {
  refresh: number;
  position: Pick<DatabasePositionQuery, "game" | "revision" | "path" | "san"> &
    Years;
  game: Game;
  search: ReturnType<typeof positionSearch>["search"];
  tab: Tab;
  showGames: () => void;
  onOpened: App["openOnBoard"];
};

function Results({
  position,
  refresh,
  game,
  search,
  tab,
  showGames,
  onOpened,
}: Props) {
  const face = use(FaceIdentity);
  const [query, setQuery] = useState<DatabasePositionQuery>({
    ...position,
    page: 1,
  });
  const [answer, setAnswer] = useState<
    DatabasePositionAnswer | { type: "Pending" }
  >({ type: "Pending" });
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState("");

  useEffect(() => search(query, setAnswer), [query, search, refresh]);

  function select(san: string | null, page = 1) {
    setOpenError("");
    setAnswer({ type: "Pending" });
    setQuery({ ...position, san, page });
  }

  async function open(
    path: string,
    number: number,
    ply: number,
    background: boolean,
    expectedFen = game.picture.fen,
  ) {
    if (opening || answer.type !== "Matches") return;
    setOpening(true);
    setOpenError("");
    try {
      const opened = await openPositionGame(query, answer, game.picture.fen, {
        path,
        number,
        ply,
        expectedFen,
      });
      onOpened({ ...opened, source: face, background });
    } catch (error) {
      setOpenError(errorText(error));
    } finally {
      setOpening(false);
    }
  }

  if (answer.type === "Pending")
    return (
      <p className={message} role="status">
        Searching…
      </p>
    );
  if (answer.type === "Refused")
    return (
      <p className={refusal} role="alert">
        {answer.reason}{" "}
        <button type="button" onClick={() => select(query.san, query.page)}>
          Retry
        </button>
      </p>
    );
  if (answer.total === 0 && query.san === null) {
    return (
      <p className={message} role="status">
        No games match this position.
      </p>
    );
  }
  if (tab === "Moves") {
    if (!answer.moves.length)
      return <p className={message}>All matching games end here.</p>;
    const played = answer.moves.reduce((sum, move) => sum + move.games, 0);
    const countWidth = Math.max(
      ...answer.moves.map(({ games }) => games.toLocaleString("en").length),
    );
    return (
      <>
        {openError && (
          <p className={refusal} role="alert">
            {openError}
          </p>
        )}
        <table className={moves} aria-label="Moves played">
          <caption>
            {played.toLocaleString("en")} {played === 1 ? "game" : "games"} with
            a next move
            <span>
              {answer.moves.length}{" "}
              {answer.moves.length === 1 ? "move" : "moves"}
            </span>
          </caption>
          <thead>
            <tr>
              <th scope="col">Move</th>
              <th scope="col" title="Share of games with a next move">
                Games
              </th>
              <th
                scope="col"
                title="White wins plus half the draws, divided by finished games"
                aria-label="White score"
              >
                White score
              </th>
              <th scope="col">Draws</th>
            </tr>
          </thead>
          <tbody>
            {answer.moves.map(({ san, games, whiteScore, draws, play }) => (
              <tr key={san}>
                <td>
                  <button
                    type="button"
                    aria-label={`Play ${san}`}
                    title={`Play ${san}`}
                    disabled={!play}
                    onClick={() => {
                      if (play)
                        void game
                          .edit({ type: "PlayMove", ...play })
                          .catch((error) => setOpenError(errorText(error)));
                    }}
                  >
                    {san}
                  </button>
                </td>
                <td
                  title={`${((games * 100) / played).toFixed(1)}% of games with a next move`}
                >
                  <button
                    type="button"
                    aria-label={`Games after ${san}`}
                    title={`Show games after ${san}`}
                    onClick={() => {
                      if (query.san !== san) select(san);
                      showGames();
                    }}
                    className={frequency}
                    style={{
                      gridTemplateColumns: `minmax(0, 1fr) ${countWidth}ch`,
                    }}
                  >
                    <span className={track} aria-hidden="true">
                      <span style={{ width: `${(games * 100) / played}%` }} />
                    </span>
                    {games.toLocaleString("en")}
                  </button>
                </td>
                <td>{whiteScore ?? "–"}</td>
                <td>{draws ?? "–"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </>
    );
  }

  const { page, san } = query;
  const first = (page - 1) * pageSize + 1;
  return (
    <>
      <div className={paging}>
        {san && (
          <button type="button" onClick={() => select(null)}>
            All games
          </button>
        )}
        <span>
          {san && `${san} · `}
          {answer.total > pageSize &&
            `${first}–${first + answer.rows.length - 1} of `}
          {answer.total.toLocaleString("en")}{" "}
          {answer.total === 1 ? "game" : "games"}
        </span>
        {(page > 1 || answer.total > pageSize) && (
          <>
            <button
              type="button"
              disabled={page === 1}
              onClick={() => select(san, page - 1)}
            >
              Previous
            </button>
            <button
              type="button"
              disabled={page * pageSize >= answer.total}
              onClick={() => select(san, page + 1)}
            >
              Next
            </button>
          </>
        )}
      </div>
      {openError && (
        <p className={refusal} role="alert">
          {openError}
        </p>
      )}
      <MatchingGames
        rows={answer.rows.map((row) => ({
          row,
          origins: [{ path: query.path, number: row.number }],
          san: null,
          ply: row.ply,
        }))}
        busy={opening}
        open={open}
      />
    </>
  );
}
