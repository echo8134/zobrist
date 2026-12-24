import { ChevronLeft, ChevronRight, Trash2 } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import styles from "../../controls/CollectionPage.module.css";
import page from "../../controls/DocumentPage.module.css";
import { GamePreview } from "../../controls/GamePreview";
import {
  basicColumns,
  copyRows,
  GameRows,
  type GameSelection,
  gamesFor,
} from "../../controls/GameRows";
import { searchText } from "../../controls/searchText";
import type { GameRow } from "../../generated/GameRow";
import { errorText } from "../../ipc";
import view from "./FilesPage.module.css";

const {
  numberColumn,
  resultColumn,
  dateColumn,
  list,
  gameActions,
  deleteGame,
  line,
} = styles;
const {
  find,
  pages,
  trigger,
  tableWidth,
  table: tableArea,
  sort: sortButton,
} = page;
const { games } = view;
const columns = [
  ["number", "Number", numberColumn],
  ["white", "White"],
  ["black", "Black"],
  ["result", "Result", resultColumn],
  ["date", "Date", dateColumn],
  ["event", "Event"],
] as const;

type GameView = {
  search: string;
  result: string;
  sort: (typeof columns)[number][0];
  descending: boolean;
  page: number;
};

export const firstView: GameView = {
  search: "",
  result: "",
  sort: "number",
  descending: false,
  page: 1,
};
const pageSize = 100;
const byName = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

export function gamesInView(
  rows: GameRow[],
  { search, result, sort, descending }: Omit<GameView, "page">,
) {
  const words = searchText(search).trim().split(/\s+/).filter(Boolean);
  const matches =
    !words.length && !result
      ? rows
      : rows.filter((row) => {
          if (result && row.result !== result) return false;
          if (!words.length) return true;
          const text = searchText(
            `${row.white} ${row.black} ${row.date} ${row.event}`,
          );
          return words.every((word) => text.includes(word));
        });
  if (sort === "number") return descending ? matches.toReversed() : matches;
  return matches.toSorted((left, right) => {
    const order = byName.compare(left[sort], right[sort]);
    return descending ? -order : order;
  });
}

type ViewProps = {
  matches: GameRow[];
  query: GameView;
  onChange: (query: GameView) => void;
};

/** Stands in the bar of the page, after the name of the file. */
export function GameFilters({
  matches,
  query,
  onChange,
  onOpen,
}: ViewProps & { onOpen: (number: number) => void }) {
  const { search, result } = query;
  const field = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        type="search"
        ref={field}
        className={find}
        aria-label="Search games"
        placeholder="Player, event or date"
        spellCheck={false}
        value={search}
        onChange={(event) =>
          onChange({ ...query, search: event.target.value, page: 1 })
        }
        onKeyDown={(event) => {
          if (
            event.key === "Enter" &&
            matches.length === 1 &&
            matches[0] &&
            !event.nativeEvent.isComposing
          )
            onOpen(matches[0].number);
        }}
      />
      <select
        className={find}
        aria-label="Filter by result"
        value={result}
        onChange={(event) =>
          onChange({ ...query, result: event.target.value, page: 1 })
        }
      >
        <option value="">All results</option>
        <option value="1-0">1-0</option>
        <option value="0-1">0-1</option>
        <option value="1/2-1/2">1/2-1/2</option>
        <option value="*">*</option>
      </select>
      {(search || result) && (
        <button
          type="button"
          className={trigger}
          onClick={() => {
            onChange({ ...query, search: "", result: "", page: 1 });
            field.current?.focus();
          }}
        >
          Clear filters
        </button>
      )}
    </>
  );
}

function pageOf(matches: GameRow[], query: GameView) {
  const page = Math.min(query.page, Math.ceil(matches.length / pageSize) || 1);
  const offset = (page - 1) * pageSize;
  return { page, offset, visible: matches.slice(offset, offset + pageSize) };
}

/** Stands at the end of the bar. */
export function GamePages({ matches, query, onChange }: ViewProps) {
  const { page, offset, visible } = pageOf(matches, query);
  const several = matches.length > pageSize;
  return (
    <>
      <span className={pages} aria-live="polite">
        {several
          ? `${offset + 1}–${offset + visible.length} of ${matches.length}`
          : (query.search || query.result) &&
            (matches.length === 1 ? "1 match" : `${matches.length} matches`)}
      </span>
      {several && (
        <>
          <button
            type="button"
            className={trigger}
            aria-label="Previous page"
            title="Previous page"
            disabled={page === 1}
            onClick={() => onChange({ ...query, page: page - 1 })}
          >
            <ChevronLeft aria-hidden="true" />
          </button>
          <button
            type="button"
            className={trigger}
            aria-label="Next page"
            title="Next page"
            disabled={offset + visible.length >= matches.length}
            onClick={() => onChange({ ...query, page: page + 1 })}
          >
            <ChevronRight aria-hidden="true" />
          </button>
        </>
      )}
    </>
  );
}

type Props = ViewProps & {
  path: string;
  /** The version of the file that the rows come from. */
  version: string | undefined;
  empty: boolean;
  previewHidden: boolean;
  hidePreview: (hidden: boolean) => void;
  /** Tells what happened to the selected games, or why nothing did. */
  report: (outcome: { done: string } | { failure: string }) => void;
  onOpen: (number: number, background?: boolean) => void;
  onDelete: ((row: GameRow) => void) | undefined;
  deleting: boolean;
  selectBeforeOpen?: boolean;
};

export function GameList({
  path,
  version,
  previewHidden,
  hidePreview,
  report,
  empty,
  matches,
  query,
  onChange,
  onOpen,
  onDelete,
  deleting,
  selectBeforeOpen = false,
}: Props) {
  const { sort, descending } = query;
  const { page, visible } = pageOf(matches, query);
  const table = useRef<HTMLDivElement>(null);
  const [picked, setPicked] = useState<{
    matches: GameRow[];
    page: number;
    selection: GameSelection;
  }>();
  const selection =
    picked?.matches === matches && picked.page === page
      ? picked.selection
      : undefined;
  // Keep the pointer over the same cell between the two clicks of a double-click.
  const preview =
    !previewHidden &&
    (visible.find((row) => row.number === selection?.current) ?? visible[0]);
  async function copy(number: number) {
    try {
      report({
        done: await copyRows(
          gamesFor(visible, selection, number),
          basicColumns,
        ),
      });
    } catch (error) {
      report({ failure: errorText(error) });
    }
  }
  const shownPage = useRef(page);
  useLayoutEffect(() => {
    if (shownPage.current === page) return;
    shownPage.current = page;
    if (table.current) table.current.scrollTop = 0;
  }, [page]);

  return (
    <div className={games}>
      <GamePreview
        game={
          preview
            ? {
                path,
                number: preview.number,
                title: `${preview.white} – ${preview.black}`,
                pgnVersion: version,
              }
            : undefined
        }
        onClose={() => hidePreview(true)}
      >
        <div className={tableWidth}>
          <div ref={table} className={tableArea}>
            <table className={list} aria-label="PGN games">
              <thead>
                <tr>
                  {columns.map(([key, name, width]) => (
                    <th
                      scope="col"
                      key={key}
                      className={width}
                      aria-sort={
                        sort === key
                          ? descending
                            ? "descending"
                            : "ascending"
                          : undefined
                      }
                    >
                      <button
                        type="button"
                        className={sortButton}
                        aria-label={name}
                        title={`Sort by ${name.toLowerCase()}`}
                        onClick={() =>
                          onChange({
                            ...query,
                            sort: key,
                            descending: sort === key && !descending,
                            page: 1,
                          })
                        }
                      >
                        {key === "number" ? "#" : name}
                        {sort === key && (
                          <span aria-hidden="true">
                            {descending ? "▾" : "▴"}
                          </span>
                        )}
                      </button>
                    </th>
                  ))}
                </tr>
              </thead>
              <GameRows
                selectBeforeOpen={selectBeforeOpen}
                rows={visible}
                open={onOpen}
                browse={{
                  selection,
                  select: (next) =>
                    setPicked({ matches, page, selection: next }),
                  copy: (number) => void copy(number),
                  showPreview: () => hidePreview(false),
                }}
                renderEvent={(row) => (
                  <div className={gameActions}>
                    <span title={row.event}>{row.event}</span>
                    {onDelete && (
                      <button
                        type="button"
                        className={deleteGame}
                        aria-label={`Delete game ${row.number}`}
                        title={`Delete game ${row.number}`}
                        disabled={deleting}
                        onClick={(event) => {
                          event.stopPropagation();
                          onDelete(row);
                        }}
                      >
                        <Trash2 aria-hidden="true" />
                      </button>
                    )}
                  </div>
                )}
              />
            </table>
            {matches.length === 0 && (
              <p className={line}>
                {empty
                  ? "This PGN is empty. Open a new board and save a game here."
                  : "No games match these filters."}
              </p>
            )}
          </div>
        </div>
      </GamePreview>
    </div>
  );
}
