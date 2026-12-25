import { BookOpen, ChevronLeft, ChevronRight, Database } from "lucide-react";
import { use, useLayoutEffect, useRef, useState } from "react";
import { PreviewBoard } from "../../component";
import { GameLine } from "../../controls/GameRows";
import { IconButton } from "../../controls/IconButton";
import type { BroadcastGame } from "../../generated/BroadcastGame";
import type { Side } from "../../generated/Side";
import { surname } from "./broadcasts";
import styles from "./EventsPage.module.css";

const { boards, player, clock, tools, book, pager } = styles;

/** The least width of a board with its frame, and about how many boards a page of them holds. */
const boardWidth = 220;
const boardsPerPage = 12;

export function Player({ game, side }: { game: BroadcastGame; side: Side }) {
  const white = side === "white";
  const name = game[side];
  const rating = white ? game.whiteElo : game.blackElo;
  const time = white ? game.whiteClock : game.blackClock;
  const result =
    game.result === "*"
      ? time
      : game.result === "1/2-1/2"
        ? "½"
        : game.result.split("-")[white ? 0 : 1];
  return (
    <span className={player} data-side={side}>
      <strong title={name}>{surname(name)}</strong>
      <span>{rating}</span>
      {result && (
        <span
          className={clock}
          data-running={game.result === "*" && game.turn === side}
        >
          {result}
        </span>
      )}
    </span>
  );
}

export function RoundBoards({
  games,
  active = true,
  open,
  save,
}: {
  games: BroadcastGame[];
  active?: boolean;
  open: (game: BroadcastGame, repertoire: boolean, background: boolean) => void;
  save: (game: BroadcastGame) => void;
}) {
  const Board = use(PreviewBoard);
  const grid = useRef<HTMLDivElement>(null);
  const [columns, setColumns] = useState(4);
  const [first, move] = useState(0);
  useLayoutEffect(() => {
    const element = grid.current;
    if (!element) return;
    const sizes = new ResizeObserver(([entry]) => {
      if (entry)
        setColumns(
          Math.max(1, Math.floor(entry.contentRect.width / boardWidth)),
        );
    });
    sizes.observe(element);
    return () => sizes.disconnect();
  }, [active]);
  if (!active) return null;
  const size = Math.ceil(boardsPerPage / columns) * columns;
  const start = Math.floor(Math.min(first, games.length - 1) / size) * size;
  const end = Math.min(start + size, games.length);
  return (
    <>
      <div
        className={boards}
        ref={grid}
        style={{
          gridTemplateColumns: `repeat(${Math.min(columns, games.length)}, minmax(0, 1fr))`,
        }}
      >
        {games.slice(start, end).map((game, offset) => {
          const title = `Open game · ${game.white} – ${game.black}`;
          return (
            <article key={start + offset}>
              <GameLine
                button={{
                  title: game.opening || title,
                  "aria-label": title,
                  disabled: false,
                }}
                open={(background) => open(game, false, background)}
              >
                <Player game={game} side="black" />
                {Board && (
                  <Board
                    fen={game.fen}
                    bottomSide="white"
                    lastMove={game.lastMove}
                  />
                )}
                <Player game={game} side="white" />
              </GameLine>
              <div className={tools}>
                {game.repertoire && (
                  <button
                    className={book}
                    type="button"
                    onClick={() => open(game, true, false)}
                  >
                    <BookOpen aria-hidden="true" /> Your repertoire ·{" "}
                    {game.repertoire}
                  </button>
                )}
                <IconButton
                  name="Save game to database…"
                  icon={Database}
                  onClick={() => save(game)}
                />
              </div>
            </article>
          );
        })}
      </div>
      {games.length > size && (
        <div className={pager}>
          <IconButton
            name="Previous boards"
            icon={ChevronLeft}
            disabled={!start}
            onClick={() => move(start - size)}
          />
          Boards {start + 1}–{end} of {games.length}
          <IconButton
            name="Next boards"
            icon={ChevronRight}
            disabled={end >= games.length}
            onClick={() => move(end)}
          />
        </div>
      )}
    </>
  );
}
