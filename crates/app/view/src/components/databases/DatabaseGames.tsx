import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Columns3,
  ListFilter,
  PanelRight,
  X,
} from "lucide-react";
import {
  type CSSProperties,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import files from "../../controls/CollectionPage.module.css";
import styles from "../../controls/DocumentPage.module.css";
import {
  basicColumns,
  type GameAction,
  type GameColumn,
  GameRows,
  type GameSelection,
  gameEntries,
  gamesFor,
} from "../../controls/GameRows";
import { Menu, type MenuGroup, type MenuPoint } from "../../controls/Menu";
import type { CollectionCard } from "../../generated/CollectionCard";
import type { DatabaseGameColumn } from "../../generated/DatabaseGameColumn";
import type { DatabaseGameQuery } from "../../generated/DatabaseGameQuery";
import { ask, errorText } from "../../ipc";
import { AnalyseGames } from "./AnalyseGames";
import { DatabaseNames, firstNames } from "./DatabaseNames";
import {
  activeFilters,
  FilterBar,
  FilterGames,
  noFilters,
} from "./FilterGames";
import { GamePreview } from "./GamePreview";
import { type GamePage, useGamePage, useNamePage } from "./gamePage";
import { isRepertoireFor } from "./Library";
import { PrintGames } from "./PrintGames";
import { useRepertoireColors } from "./repertoireColors";

const { table: stylesTable, tableWidth } = styles;
const { bar, trigger, badge, divider, message, pages, views, find } = styles;
const { sort, detail } = styles;
const { numberColumn, resultColumn, dateColumn, refusal } = files;
const { list: listTable } = files;

const columns: readonly {
  key: GameColumn;
  title: string;
  width?: string | undefined;
  sort?: DatabaseGameColumn;
}[] = [
  { key: "white", title: "White", sort: "White" },
  { key: "black", title: "Black", sort: "Black" },
  { key: "result", title: "Result", sort: "Result", width: resultColumn },
  { key: "date", title: "Date", sort: "Date", width: dateColumn },
  { key: "event", title: "Event", sort: "Event" },
  { key: "eco", title: "ECO", width: detail },
  { key: "whiteElo", title: "White Elo", width: detail },
  { key: "blackElo", title: "Black Elo", width: detail },
];
export const firstPage: DatabaseGameQuery = {
  ...noFilters,
  sort: "Number",
  descending: false,
  page: 1,
};
export const pageSize = 100;

const viewNames = ["Games", "Players", "Tournaments"] as const;

const numberHeading = {
  key: "number",
  title: "#",
  sort: "Number",
  width: numberColumn,
} as const;

type Props = {
  selectBeforeOpen?: boolean;
  refresh?: number;
  /** Stands first in the bar. */
  heading?: ReactNode;
  /** Stands between the bar and the games. */
  children?: ReactNode;
  path: string;
  card: CollectionCard;
  saveCard: (card: CollectionCard) => Promise<void>;
  busy: boolean;
  /** Announces a new collection that Rust has saved and registered. */
  created: (path: string) => void;
  openDatabase: (path: string, title: string) => void;
  open: (
    number: number,
    query: DatabaseGameQuery,
    position: number,
    total: number,
    background?: boolean,
  ) => void;
};

/** The bar of a database. It holds only the heading until the games can be listed. */
export function DatabaseBar({ children }: { children: ReactNode }) {
  return (
    <div role="toolbar" aria-label="Database" className={bar}>
      {children}
    </div>
  );
}

export function DatabaseGames({
  selectBeforeOpen = false,
  heading,
  children,
  path,
  open,
  card,
  saveCard,
  busy,
  created,
  openDatabase,
  refresh = 0,
}: Props) {
  const [filtering, setFiltering] = useState(false);
  const filterButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!filtering) return;
    const opener = filterButton.current;
    // Nothing behind the window takes the focus before it is gone.
    return () => opener?.focus();
  }, [filtering]);
  const [actionMenu, setActionMenu] = useState<MenuPoint>();
  const actionButton = useRef<HTMLButtonElement>(null);
  const [shown, setShown] = useState(basicColumns);
  const visible = columns.filter(({ key }) => shown.includes(key));
  const [columnMenu, setColumnMenu] = useState<MenuPoint>();
  const chooser = useRef<HTMLButtonElement>(null);
  function below(element: Element): MenuPoint {
    const { left, bottom } = element.getBoundingClientRect();
    return { x: left, y: bottom };
  }
  const [picked, setPicked] = useState<{
    page: GamePage;
    selection: GameSelection;
  }>();
  const [previewHidden, hidePreview] = useState(false);
  const [done, setDone] = useState("");
  const [analysing, setAnalysing] = useState<number[]>();
  const [failure, setFailure] = useState("");
  const [printed, setPrinted] = useState<number[]>();
  const [query, setQuery] = useState(firstPage);
  const [view, setView] = useState<(typeof viewNames)[number]>("Games");
  const gamesButton = useRef<HTMLButtonElement>(null);
  const [order, setOrder] = useState(firstNames);
  const nameQuery = useMemo(
    () => (view === "Games" ? null : { ...order, of: view, games: query }),
    [view, order, query],
  );
  const nameAnswer = useNamePage(path, nameQuery, refresh);
  // A list out of view waits, because each reads the whole collection.
  const answer = useGamePage(path, nameQuery ? null : query, refresh);
  const filtered = activeFilters(query).length;
  const result =
    answer?.path === path && answer.refresh === refresh ? answer.page : null;
  const updating = answer?.query !== query;
  const page = typeof result === "string" ? null : result;
  const visibleQuery = page && answer ? answer.query : query;
  const selection = picked?.page === page ? picked.selection : undefined;
  // Keep the pointer over the same cell between the two clicks of a double-click.
  const preview =
    !previewHidden &&
    (page?.rows.find((row) => row.number === selection?.current) ??
      page?.rows[0]);
  const countSelected = selection?.numbers.size ?? 0;
  useEffect(() => {
    if (!done) return;
    const timer = window.setTimeout(() => setDone(""), 1800);
    return () => window.clearTimeout(timer);
  }, [done]);
  const bothColors =
    isRepertoireFor("white", card.role) && isRepertoireFor("black", card.role);
  const colors = useRepertoireColors(path, bothColors, refresh, setFailure);
  const colorEntries =
    colors &&
    ((number: number): MenuGroup => {
      const numbers = page
        ? gamesFor(page.rows, selection, number).map((row) => row.number)
        : [];
      return {
        group: "Train as",
        entries: colors.choices.map(({ side, name }) => ({
          name,
          checked: numbers.every((number) => colors.sideOf(number) === side),
          disabled: updating,
          run: () => colors.choose(numbers, side),
        })),
      };
    });
  async function copyPgn(numbers: number[]) {
    const contents = ask({
      type: "UseDatabaseGames",
      path,
      numbers,
      action: { type: "Copy" },
    }).then(({ text }) => {
      if (text === null) throw new Error("There is no PGN to copy.");
      return new Blob([text], { type: "text/plain" });
    });
    // Start the write during the click, even when the PGN is still pending.
    async function write() {
      await navigator.clipboard.write([
        new ClipboardItem({ "text/plain": contents }),
      ]);
    }
    // A denied write may never read the contents. Observe both failures.
    const [data, clipboard] = await Promise.allSettled([contents, write()]);
    if (data.status === "rejected") throw data.reason;
    if (clipboard.status === "rejected")
      throw new Error("Could not copy PGN to the clipboard.");
  }
  async function act(number: number, action: GameAction) {
    if (!page || updating) return;
    const numbers = gamesFor(page.rows, selection, number).map(
      (row) => row.number,
    );
    if (action === "Analyse") {
      setAnalysing(numbers);
      return;
    }
    const games = numbers.length === 1 ? "1 game" : `${numbers.length} games`;
    setFailure("");
    if (action === "Print") {
      setPrinted(numbers);
      return;
    }
    try {
      if (action === "Copy") {
        await copyPgn(numbers);
        setDone(`Copied ${games}`);
        return;
      }
      const { path: destination } =
        action === "Export"
          ? await ask({ type: "PickPgnPath", choice: "New", folder: null })
          : await ask({ type: "PickNewDatabasePath" });
      if (!destination) return;
      await ask({
        type: "UseDatabaseGames",
        path,
        numbers,
        action: { type: action, destination },
      });
      if (action === "Train") {
        created(destination);
        setDone(`Created a training collection with ${games}`);
      } else setDone(`Exported ${games}`);
    } catch (error) {
      setFailure(errorText(error));
    }
  }
  async function copy(number: number) {
    if (!page || updating) return;
    const rows = gamesFor(page.rows, selection, number);
    const text = rows
      .map((row) =>
        [row.number, ...visible.map(({ key }) => row[key] ?? "–")].join("\t"),
      )
      .join("\n");
    try {
      await navigator.clipboard.writeText(text);
      setDone(rows.length === 1 ? "Copied row" : `Copied ${rows.length} rows`);
    } catch (error) {
      setFailure(errorText(error));
    }
  }
  // The rows stay while the next ones load, except those of the other list.
  const names =
    nameAnswer?.path === path && nameAnswer.query.of === view
      ? nameAnswer
      : null;
  const list = nameQuery
    ? {
        number: order.page,
        answer: names?.page ?? null,
        loading: names?.query !== nameQuery || names.refresh !== refresh,
        turn: (page: number) => setOrder({ ...order, page }),
      }
    : {
        number: query.page,
        answer: result,
        loading: updating,
        turn: (page: number) => setQuery({ ...query, page }),
      };
  const listed = typeof list.answer === "string" ? null : list.answer;
  const hasPages = list.number > 1 || (listed && listed.total > pageSize);
  const noun = view.toLowerCase();

  let status = "";
  if (list.loading) {
    status = `Loading ${noun}…`;
  } else if (!listed) {
    status = list.answer === null ? `Loading ${noun}…` : "";
  } else if (listed.rows.length === 0) {
    status = `No matching ${noun}`;
  } else if (hasPages) {
    const first = (list.number - 1) * pageSize + 1;
    status = `${first}–${first + listed.rows.length - 1} of ${listed.total}`;
  } else if (nameQuery) {
    status = `${listed.total} ${listed.total === 1 ? noun.slice(0, -1) : noun}`;
  } else if (filtered) {
    status = `${listed.total} ${listed.total === 1 ? "match" : "matches"}`;
  }

  function filter(next: DatabaseGameQuery) {
    setQuery(next);
    setOrder({ ...order, page: 1 });
  }
  function choose(name: string) {
    const { extra } = query;
    filter({
      ...query,
      extra:
        view === "Players"
          ? { ...extra, players: [...new Set([...extra.players, name])] }
          : { ...extra, tournament: name },
      page: 1,
    });
    setView("Games");
    // The chosen row goes away with its list.
    gamesButton.current?.focus();
  }

  const selectedEntries = (current: number) => [
    ...gameEntries({
      selected: true,
      act: (action) => void act(current, action),
      copy: () => void copy(current),
    }),
    ...(colorEntries ? [colorEntries(current)] : []),
  ];

  return (
    <>
      <DatabaseBar>
        {heading}
        {heading && <span className={divider} />}
        <fieldset className={views} aria-label="View">
          {viewNames.map((name) => (
            <button
              key={name}
              type="button"
              ref={name === "Games" ? gamesButton : undefined}
              className={trigger}
              aria-pressed={view === name}
              onClick={() => {
                if (name === view) return;
                setView(name);
                setOrder(firstNames);
              }}
            >
              {name}
            </button>
          ))}
        </fieldset>
        <span className={divider} />
        <button
          type="button"
          ref={filterButton}
          className={trigger}
          aria-haspopup="dialog"
          aria-expanded={filtering}
          onClick={() => setFiltering(true)}
        >
          <ListFilter aria-hidden="true" />
          Filter
          {filtered > 0 && <span className={badge}>{filtered}</span>}
        </button>
        {filtered > 0 && (
          <button
            type="button"
            className={trigger}
            aria-label="Clear filters"
            title="Clear filters"
            onClick={() => {
              filter({ ...query, ...noFilters, page: 1 });
              // This button goes away with the last filter.
              filterButton.current?.focus();
            }}
          >
            <X aria-hidden="true" />
          </button>
        )}
        {nameQuery ? (
          <input
            key={view}
            type="search"
            className={find}
            aria-label={`Find ${noun}`}
            placeholder={`Find ${noun}`}
            value={order.find}
            onChange={(event) =>
              setOrder({ ...order, find: event.target.value, page: 1 })
            }
          />
        ) : (
          <button
            type="button"
            ref={actionButton}
            className={trigger}
            aria-haspopup="menu"
            aria-expanded={!!actionMenu}
            disabled={updating || !selection?.current}
            title="Actions for the selected games"
            onClick={(event) => setActionMenu(below(event.currentTarget))}
          >
            Actions
            <ChevronDown aria-hidden="true" />
          </button>
        )}
        {actionMenu && (
          <Menu
            name="Actions"
            placement={{ point: actionMenu }}
            entries={
              selection?.current ? selectedEntries(selection.current) : []
            }
            onClose={(reason) => {
              setActionMenu(undefined);
              if (reason === "dismiss") actionButton.current?.focus();
            }}
          />
        )}
        <span role="status">
          {done ||
            (countSelected > 0 && !nameQuery
              ? `${countSelected} selected`
              : "")}
        </span>
        <p aria-live="polite" className={pages}>
          {status}
        </p>
        {hasPages && (
          <>
            <button
              type="button"
              className={trigger}
              aria-label="Previous page"
              title="Previous page"
              disabled={list.loading || !listed || list.number === 1}
              onClick={() => list.turn(list.number - 1)}
            >
              <ChevronLeft aria-hidden="true" />
            </button>
            <button
              type="button"
              className={trigger}
              aria-label="Next page"
              title="Next page"
              disabled={
                list.loading ||
                !listed ||
                list.number * pageSize >= listed.total
              }
              onClick={() => list.turn(list.number + 1)}
            >
              <ChevronRight aria-hidden="true" />
            </button>
          </>
        )}
        {!nameQuery && (
          <>
            <button
              type="button"
              ref={chooser}
              className={trigger}
              aria-label="Choose game columns"
              title="Choose game columns"
              aria-haspopup="menu"
              aria-expanded={!!columnMenu}
              onClick={(event) => setColumnMenu(below(event.currentTarget))}
            >
              <Columns3 aria-hidden="true" />
            </button>
            {columnMenu && (
              <Menu
                name="Game columns"
                placement={{ point: columnMenu }}
                entries={[
                  {
                    name: "#",
                    checked: true,
                    disabled: true,
                    run: () => undefined,
                  },
                  ...columns.map(({ key, title }) => {
                    const checked = shown.includes(key);
                    return {
                      name: title,
                      checked,
                      disabled: false,
                      staysOpen: true,
                      run: () =>
                        setShown(
                          checked
                            ? shown.filter((other) => other !== key)
                            : [...shown, key],
                        ),
                    };
                  }),
                ]}
                onClose={(reason) => {
                  setColumnMenu(undefined);
                  // The heading under the cursor may be hidden by now.
                  if (reason === "dismiss")
                    chooser.current?.focus({ preventScroll: true });
                }}
              />
            )}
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
          </>
        )}
      </DatabaseBar>
      <FilterBar
        query={query}
        card={card}
        apply={(next) => {
          filter(next);
          // The button of a removed filter goes away with it.
          filterButton.current?.focus();
        }}
      />
      {children}
      {printed && (
        <PrintGames
          path={path}
          numbers={printed}
          onClose={() => setPrinted(undefined)}
        />
      )}
      {failure && (
        <p role="alert" className={`${message} ${refusal}`}>
          {failure}
        </p>
      )}
      {typeof list.answer === "string" && !list.loading && (
        <p role="status" className={`${message} ${refusal}`}>
          {list.answer}
        </p>
      )}
      <AnalyseGames
        path={path}
        numbers={analysing}
        onClose={() => setAnalysing(undefined)}
        created={created}
        openDatabase={openDatabase}
      />
      {filtering && (
        <FilterGames
          path={path}
          query={query}
          refresh={refresh}
          card={card}
          saveCard={saveCard}
          busy={busy}
          apply={(next) => {
            filter(next);
            setFiltering(false);
          }}
          onClose={() => setFiltering(false)}
        />
      )}
      {nameQuery ? (
        <DatabaseNames
          key={view}
          order={(listed && names?.query) || nameQuery}
          rows={names && typeof names.page !== "string" ? names.page.rows : []}
          updating={list.loading}
          sortBy={(column) =>
            setOrder({
              ...order,
              sort: column,
              // Names start with A, everything else with the largest value.
              descending:
                order.sort === column ? !order.descending : column !== "Name",
              page: 1,
            })
          }
          choose={choose}
        />
      ) : (
        <GamePreview
          game={
            preview
              ? {
                  path,
                  number: preview.number,
                  title: `${preview.white} – ${preview.black}`,
                }
              : undefined
          }
          onClose={() => hidePreview(true)}
        >
          <div className={tableWidth}>
            <div className={stylesTable}>
              <table
                className={listTable}
                aria-label="Collection games"
                aria-busy={updating}
                style={
                  {
                    "--column-change": `${(shown.length + (colors ? 1 : 0) - basicColumns.length) * 6}rem`,
                  } as CSSProperties
                }
              >
                <thead
                  onContextMenu={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    if (event.clientX)
                      setColumnMenu({ x: event.clientX, y: event.clientY });
                    else if (event.target instanceof Element)
                      setColumnMenu(below(event.target));
                  }}
                >
                  <tr>
                    {[numberHeading, ...visible].map((shownColumn) => {
                      const { key, title, width, sort: column } = shownColumn;
                      if (!column)
                        return (
                          <th key={key} scope="col" className={width}>
                            {title}
                          </th>
                        );
                      const sorted = visibleQuery.sort === column;
                      return (
                        <th
                          key={key}
                          className={width}
                          scope="col"
                          aria-sort={
                            sorted
                              ? visibleQuery.descending
                                ? "descending"
                                : "ascending"
                              : undefined
                          }
                        >
                          <button
                            type="button"
                            className={sort}
                            aria-label={column}
                            onClick={() =>
                              setQuery({
                                ...query,
                                sort: column,
                                descending:
                                  query.sort === column && !query.descending,
                                page: 1,
                              })
                            }
                          >
                            {title}
                            {sorted && (
                              <span aria-hidden="true">
                                {visibleQuery.descending ? "▾" : "▴"}
                              </span>
                            )}
                          </button>
                        </th>
                      );
                    })}
                    {colors && (
                      <th scope="col" className={detail}>
                        Train as
                      </th>
                    )}
                  </tr>
                </thead>
                <GameRows
                  selectBeforeOpen={selectBeforeOpen}
                  columns={visible.map(({ key }) => key)}
                  lastColumn={colors?.nameOf}
                  inactive={updating}
                  browse={
                    page
                      ? {
                          selection,
                          select: (next) =>
                            setPicked({ page, selection: next }),
                          copy,
                          act,
                          group: colorEntries,
                          showPreview: () => hidePreview(false),
                        }
                      : undefined
                  }
                  rows={page?.rows ?? []}
                  open={(number, background) => {
                    if (!page || updating) return;
                    const index = page.rows.findIndex(
                      (row) => row.number === number,
                    );
                    if (index >= 0)
                      open(
                        number,
                        query,
                        (query.page - 1) * pageSize + index + 1,
                        page.total,
                        background,
                      );
                  }}
                />
              </table>
            </div>
          </div>
        </GamePreview>
      )}
    </>
  );
}
