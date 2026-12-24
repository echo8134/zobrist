import {
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  Search,
  Trash2,
} from "lucide-react";
import { useMemo, useRef } from "react";
import styles from "../../controls/CollectionPage.module.css";
import { GameRows } from "../../controls/GameRows";
import { searchText } from "../../controls/searchText";
import type { GameRow } from "../../generated/GameRow";
import view from "./FilesPage.module.css";

const {
  numberColumn,
  resultColumn,
  dateColumn,
  list,
  gameActions,
  deleteGame,
  button,
  line,
} = styles;
const {
  filters,
  search: searchField,
  matches: matchCount,
  tableArea,
  games,
} = view;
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

type Props = {
  rows: GameRow[];
  query: GameView;
  onChange: (query: GameView) => void;
  onOpen: (number: number, background?: boolean) => void;
  onDelete: ((row: GameRow) => void) | undefined;
  deleting: boolean;
  selectBeforeOpen?: boolean;
};

export function GameList({
  rows,
  query,
  onChange,
  onOpen,
  onDelete,
  deleting,
  selectBeforeOpen = false,
}: Props) {
  const { search, result, sort, descending } = query;
  const matches = useMemo(
    () => gamesInView(rows, { search, result, sort, descending }),
    [rows, search, result, sort, descending],
  );
  const field = useRef<HTMLInputElement>(null);
  const gameList = useRef<HTMLDivElement>(null);
  const page = Math.min(query.page, Math.ceil(matches.length / pageSize) || 1);
  const offset = (page - 1) * pageSize;
  const visible = matches.slice(offset, offset + pageSize);
  const filtered = search || result;
  const Arrow = descending ? ArrowDown : ArrowUp;
  const goTo = (page: number) => {
    onChange({ ...query, page });
    gameList.current?.scrollIntoView({ block: "start" });
  };

  return (
    <div ref={gameList}>
      {rows.length > 0 && (
        <div className={filters}>
          <div className={searchField}>
            <Search aria-hidden="true" />
            <input
              type="search"
              ref={field}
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
          </div>
          <select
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
          {filtered && (
            <button
              type="button"
              className={button}
              onClick={() => {
                onChange({ ...query, search: "", result: "", page: 1 });
                field.current?.focus();
              }}
            >
              Clear filters
            </button>
          )}
          {(filtered || matches.length > pageSize) && (
            <span className={matchCount} aria-live="polite">
              {matches.length > pageSize
                ? `${offset + 1}–${offset + visible.length} of ${matches.length}`
                : matches.length === 1
                  ? "1 match"
                  : `${matches.length} matches`}
            </span>
          )}
          {matches.length > pageSize && (
            <>
              <button
                type="button"
                className={button}
                aria-label="Previous page"
                title="Previous page"
                disabled={page === 1}
                onClick={() => goTo(page - 1)}
              >
                <ChevronLeft aria-hidden="true" />
              </button>
              <button
                type="button"
                className={button}
                aria-label="Next page"
                title="Next page"
                disabled={offset + visible.length >= matches.length}
                onClick={() => goTo(page + 1)}
              >
                <ChevronRight aria-hidden="true" />
              </button>
            </>
          )}
        </div>
      )}
      <div className={tableArea}>
        <table className={`${list} ${games}`} aria-label="PGN games">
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
                    {sort === key && <Arrow aria-hidden="true" />}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <GameRows
            selectBeforeOpen={selectBeforeOpen}
            rows={visible}
            open={onOpen}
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
      </div>
      {rows.length === 0 ? (
        <p className={line}>
          This PGN is empty. Open a new board and save a game here.
        </p>
      ) : (
        matches.length === 0 && (
          <p className={line}>No games match these filters.</p>
        )
      )}
    </div>
  );
}
