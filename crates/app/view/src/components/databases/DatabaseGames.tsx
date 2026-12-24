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
  useRef,
  useState,
} from "react";
import files from "../../controls/CollectionPage.module.css";
import {
  basicColumns,
  type GameAction,
  type GameColumn,
  GameRows,
  type GameSelection,
  gameEntries,
  gamesFor,
} from "../../controls/GameRows";
import { Menu, type MenuPoint } from "../../controls/Menu";
import type { CollectionCard } from "../../generated/CollectionCard";
import type { DatabaseGameColumn } from "../../generated/DatabaseGameColumn";
import type { DatabaseGameQuery } from "../../generated/DatabaseGameQuery";
import { ask, errorText } from "../../ipc";
import { AnalyseGames } from "./AnalyseGames";
import styles from "./DatabaseGames.module.css";
import {
  activeFilters,
  FilterBar,
  FilterGames,
  noFilters,
} from "./FilterGames";
import { GamePreview } from "./GamePreview";
import { type GamePage, useGamePage } from "./gamePage";
import { PrintGames } from "./PrintGames";

const { table: stylesTable, tableWidth } = styles;
const { bar, trigger, badge, divider, message, pages } = styles;
const { sort, detail } = styles;
const { numberColumn, resultColumn, dateColumn, refusal, list } = files;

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
  const answer = useGamePage(path, query, refresh);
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
  const hasPages =
    query.page > 1 ||
    (answer && typeof answer.page !== "string" && answer.page.total > pageSize);

  let status = "";
  if (updating) {
    status = "Loading games…";
  } else if (!page) {
    status = result === null ? "Loading games…" : "";
  } else if (page.rows.length === 0) {
    status = "No matching games";
  } else if (hasPages) {
    const first = (query.page - 1) * pageSize + 1;
    status = `${first}–${first + page.rows.length - 1} of ${page.total}`;
  } else if (filtered) {
    status = `${page.total} ${page.total === 1 ? "match" : "matches"}`;
  }

  const selectedEntries = (current: number) =>
    gameEntries({
      selected: true,
      act: (action) => void act(current, action),
      copy: () => void copy(current),
    });

  return (
    <>
      <DatabaseBar>
        {heading}
        {heading && <span className={divider} />}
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
              setQuery({ ...query, ...noFilters, page: 1 });
              // This button goes away with the last filter.
              filterButton.current?.focus();
            }}
          >
            <X aria-hidden="true" />
          </button>
        )}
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
          {done || (countSelected > 0 ? `${countSelected} selected` : "")}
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
              disabled={updating || !page || query.page === 1}
              onClick={() => setQuery({ ...query, page: query.page - 1 })}
            >
              <ChevronLeft aria-hidden="true" />
            </button>
            <button
              type="button"
              className={trigger}
              aria-label="Next page"
              title="Next page"
              disabled={
                updating || !page || query.page * pageSize >= page.total
              }
              onClick={() => setQuery({ ...query, page: query.page + 1 })}
            >
              <ChevronRight aria-hidden="true" />
            </button>
          </>
        )}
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
      </DatabaseBar>
      <FilterBar
        query={query}
        card={card}
        apply={(next) => {
          setQuery(next);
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
      {typeof result === "string" && !updating && (
        <p role="status" className={`${message} ${refusal}`}>
          {result}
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
            setQuery(next);
            setFiltering(false);
          }}
          onClose={() => setFiltering(false)}
        />
      )}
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
              className={list}
              aria-label="Collection games"
              aria-busy={updating}
              style={
                {
                  "--column-change": `${(shown.length - basicColumns.length) * 6}rem`,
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
                </tr>
              </thead>
              <GameRows
                selectBeforeOpen={selectBeforeOpen}
                columns={visible.map(({ key }) => key)}
                inactive={updating}
                browse={
                  page
                    ? {
                        selection,
                        select: (next) => setPicked({ page, selection: next }),
                        copy,
                        act,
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
    </>
  );
}
