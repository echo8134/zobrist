import {
  Bookmark,
  Columns3,
  Copy,
  PanelRightOpen,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { type CSSProperties, useEffect, useRef, useState } from "react";
import files from "../../controls/CollectionPage.module.css";
import {
  basicColumns,
  type GameAction,
  type GameColumn,
  GameRows,
  type GameSelection,
  gamesFor,
} from "../../controls/GameRows";
import { Menu, type MenuPoint } from "../../controls/Menu";
import type { CollectionCard } from "../../generated/CollectionCard";
import type { DatabaseGameColumn } from "../../generated/DatabaseGameColumn";
import type { DatabaseGameQuery } from "../../generated/DatabaseGameQuery";
import type { HeaderFilters } from "../../generated/HeaderFilters";
import type { Response } from "../../generated/Response";
import { ask, errorText } from "../../ipc";
import { AnalyseGames } from "./AnalyseGames";
import styles from "./DatabaseGames.module.css";
import { GamePreview } from "./GamePreview";
import { PrintGames } from "./PrintGames";

const { saved: stylesSaved, table: stylesTable, selectionTools } = styles;
const { filters, paging, sort, detail, tableWidth } = styles;
const { numberColumn, resultColumn, dateColumn, button, count, refusal, list } =
  files;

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
const textFilters = [
  ["player", "Player"],
  ["event", "Event"],
  ["year", "Year"],
] as const;
const extraFilters: HeaderFilters = {
  white: "",
  black: "",
  since: null,
  until: null,
};
const emptyFilters = { player: null, event: null, year: null, result: null };
export const firstPage: DatabaseGameQuery = {
  ...emptyFilters,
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

type Page = Extract<Response, { type: "ListDatabaseGames" }>;
type Props = {
  selectBeforeOpen?: boolean;
  refresh?: number;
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
    match?: { ply: number; expectedFen: string },
    background?: boolean,
  ) => void;
};

export function DatabaseGames({
  selectBeforeOpen = false,
  path,
  open,
  card,
  saveCard,
  busy,
  created,
  openDatabase,
  refresh = 0,
}: Props) {
  const [advanced, setAdvanced] = useState(false);
  const [shown, setShown] = useState(basicColumns);
  const visible = columns.filter(({ key }) => shown.includes(key));
  const [columnMenu, setColumnMenu] = useState<MenuPoint>();
  const chooser = useRef<HTMLButtonElement>(null);
  function chooseColumnsBelow(element: Element) {
    const { left, bottom } = element.getBoundingClientRect();
    setColumnMenu({ x: left, y: bottom });
  }
  const [naming, setNaming] = useState(false);
  const [picked, setPicked] = useState<{
    page: Page;
    selection: GameSelection;
  }>();
  const [previewHidden, hidePreview] = useState(false);
  const [done, setDone] = useState("");
  const [analysing, setAnalysing] = useState<number[]>();
  const [label, setLabel] = useState("");
  const [failure, setFailure] = useState("");
  const [printed, setPrinted] = useState<number[]>();
  async function save(next: CollectionCard, adding = false) {
    setFailure("");
    try {
      await saveCard(next);
      if (adding) {
        setNaming(false);
        setLabel("");
      }
    } catch (cause) {
      setFailure(errorText(cause));
    }
  }
  const [query, setQuery] = useState(firstPage);
  const [answer, setAnswer] = useState<{
    path: string;
    query: DatabaseGameQuery;
    refresh: number;
    page: Page | string;
  } | null>(null);
  const pending = useRef(Promise.resolve());

  useEffect(() => {
    let current = true;
    // A slower collection scan may outlive several keystrokes. Only start the latest waiting scan.
    pending.current = pending.current.then(async () => {
      if (!current) return;
      try {
        const page = await ask({ type: "ListDatabaseGames", path, query });
        if (current) setAnswer({ path, query, refresh, page });
      } catch (error) {
        if (current) setAnswer({ path, query, refresh, page: String(error) });
      }
    });
    return () => {
      current = false;
    };
  }, [path, query, refresh]);

  function filter(key: keyof typeof emptyFilters, value: string) {
    setQuery({ ...query, [key]: value || null, page: 1 });
  }

  function updateExtra(change: Partial<HeaderFilters>) {
    const { extra, ...basic } = query;
    const next = { ...(extra ?? extraFilters), ...change };
    const active =
      next.white || next.black || next.since !== null || next.until !== null;
    setQuery({ ...basic, ...(active && { extra: next }), page: 1 });
  }
  const filtered =
    query.player || query.event || query.year || query.result || query.extra;
  const taken = card.searches.some(
    (saved) => saved.name.toLowerCase() === label.trim().toLowerCase(),
  );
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
  } else if (typeof result === "string") {
    status = result;
  } else if (!page) {
    status = "Loading games…";
  } else if (page.rows.length === 0) {
    status = "No matching games";
  } else if (hasPages) {
    const first = (query.page - 1) * pageSize + 1;
    status = `${first}–${first + page.rows.length - 1} of ${page.total}`;
  } else if (filtered) {
    status = `${page.total} ${page.total === 1 ? "match" : "matches"}`;
  }

  return (
    <>
      {printed && (
        <PrintGames
          path={path}
          numbers={printed}
          onClose={() => setPrinted(undefined)}
        />
      )}
      {failure && (
        <p role="alert" className={refusal}>
          {failure}
        </p>
      )}
      <AnalyseGames
        path={path}
        numbers={analysing}
        onClose={() => setAnalysing(undefined)}
        created={created}
        openDatabase={openDatabase}
      />
      {card.searches.length > 0 && (
        <div className={stylesSaved}>
          <span>Saved searches</span>
          {card.searches.map((search) => (
            <div key={search.name}>
              <button
                type="button"
                onClick={() => {
                  setAdvanced(!!search.query.extra);
                  setQuery({ ...search.query, page: 1 });
                }}
              >
                {search.name}
              </button>
              <button
                type="button"
                disabled={busy}
                title="Remove saved search"
                aria-label={`Remove saved search ${search.name}`}
                onClick={() =>
                  void save({
                    ...card,
                    searches: card.searches.filter((other) => other !== search),
                  })
                }
              >
                <X size={13} aria-hidden="true" />
              </button>
            </div>
          ))}
        </div>
      )}
      <div className={filters}>
        {textFilters.map(([key, label]) => (
          <label key={key}>
            {label}
            <input
              type="text"
              size={key === "year" ? 4 : 14}
              inputMode={key === "year" ? "numeric" : "text"}
              maxLength={key === "year" ? 4 : undefined}
              value={query[key] ?? ""}
              onChange={(event) => filter(key, event.target.value)}
            />
          </label>
        ))}
        <label>
          Result
          <select
            value={query.result ?? ""}
            onChange={(event) => filter("result", event.target.value)}
          >
            <option value="">All results</option>
            {["1-0", "0-1", "1/2-1/2", "*"].map((value) => (
              <option key={value}>{value}</option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className={button}
          aria-expanded={advanced}
          onClick={() => setAdvanced(!advanced)}
        >
          <SlidersHorizontal aria-hidden="true" />
          {query.extra ? "More filters •" : "More filters"}
        </button>
        <button
          type="button"
          className={button}
          aria-expanded={naming}
          onClick={() => setNaming(!naming)}
          disabled={busy}
        >
          <Bookmark aria-hidden="true" />
          Save search…
        </button>
        <button
          type="button"
          className={button}
          disabled={!filtered}
          onClick={() =>
            setQuery({
              ...firstPage,
              sort: query.sort,
              descending: query.descending,
            })
          }
        >
          Clear filters
        </button>
      </div>
      {advanced && (
        <div className={filters}>
          {(["white", "black"] as const).map((key) => (
            <label key={key}>
              {key === "white" ? "White player" : "Black player"}
              <input
                type="text"
                size={14}
                value={query.extra?.[key] ?? ""}
                onChange={(event) => updateExtra({ [key]: event.target.value })}
              />
            </label>
          ))}
          {(["since", "until"] as const).map((key) => (
            <label key={key}>
              {key === "since" ? "From year" : "Through year"}
              <input
                type="text"
                size={4}
                maxLength={4}
                inputMode="numeric"
                value={query.extra?.[key] ?? ""}
                onChange={(event) => {
                  const value = event.target.value;
                  if (/^\d{0,4}$/.test(value))
                    updateExtra({ [key]: value ? Number(value) : null });
                }}
              />
            </label>
          ))}
        </div>
      )}
      {naming && (
        <form
          className={filters}
          onSubmit={(event) => {
            event.preventDefault();
            if (busy || !label.trim() || taken || updating || !page) return;
            void save(
              {
                ...card,
                searches: [
                  ...card.searches,
                  { name: label.trim(), query: { ...query, page: 1 } },
                ],
              },
              true,
            );
          }}
        >
          <label>
            Search name
            <input
              type="text"
              required
              disabled={busy}
              maxLength={60}
              value={label}
              onChange={(event) => setLabel(event.target.value)}
            />
          </label>
          {taken && <span className={refusal}>Choose a different name.</span>}
          <button
            type="submit"
            className={button}
            disabled={busy || taken || !label.trim() || !page || updating}
          >
            Save filters and sort
          </button>
          <button
            type="button"
            className={button}
            onClick={() => setNaming(false)}
          >
            Cancel
          </button>
        </form>
      )}
      <div className={paging}>
        <p
          aria-live="polite"
          className={typeof result === "string" ? refusal : count}
        >
          {status}
        </p>
        <div className={selectionTools}>
          <button
            type="button"
            ref={chooser}
            className={button}
            aria-label="Choose game columns"
            title="Choose game columns"
            aria-haspopup="menu"
            aria-expanded={!!columnMenu}
            onClick={(event) => chooseColumnsBelow(event.currentTarget)}
          >
            <Columns3 size={15} aria-hidden="true" />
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
          {previewHidden && (
            <button
              type="button"
              className={button}
              onClick={() => hidePreview(false)}
            >
              <PanelRightOpen size={15} aria-hidden="true" /> Show preview
            </button>
          )}
          <span role="status">
            {done || (countSelected > 0 ? `${countSelected} selected` : "")}
          </span>
          <button
            type="button"
            className={button}
            disabled={updating || !selection?.current}
            title="Copy selected table rows (Ctrl+C)"
            onClick={() => selection?.current && void copy(selection.current)}
          >
            <Copy aria-hidden="true" />
            Copy rows
          </button>
        </div>
        {hasPages && (
          <>
            <button
              type="button"
              className={button}
              disabled={updating || !page || query.page === 1}
              onClick={() => setQuery({ ...query, page: query.page - 1 })}
            >
              Previous
            </button>
            <button
              type="button"
              className={button}
              disabled={
                updating || !page || query.page * pageSize >= page.total
              }
              onClick={() => setQuery({ ...query, page: query.page + 1 })}
            >
              Next
            </button>
          </>
        )}
      </div>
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
        onOpen={(ply, expectedFen) => {
          if (!page || !preview || updating) return;
          const index = page.rows.indexOf(preview);
          if (index >= 0)
            open(
              preview.number,
              query,
              (query.page - 1) * pageSize + index + 1,
              page.total,
              { ply, expectedFen },
            );
        }}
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
                    chooseColumnsBelow(event.target);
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
                      undefined,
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
