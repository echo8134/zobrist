import {
  ArrowLeft,
  ChevronFirst,
  ChevronLast,
  ChevronLeft,
  ChevronRight,
  Database,
  FlipVertical2,
  NotebookPen,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ReadOnlyBoard } from "../board/Board";
import { IconButton } from "../controls/IconButton";
import {
  type Client,
  type Game,
  type Matches,
  message,
  type Position,
  type User,
} from "./api";

type Props = {
  api: Client;
  collections: User["collections"];
  analyze: (game: Game) => void;
};

type OpenGame = { game: Game; match: number; ply: number };

export function References({ api, collections, analyze }: Props) {
  const [source, setSource] = useState(collections[0]?.id);
  const [line, setLine] = useState<Position[]>([]);
  const [page, setPage] = useState(1);
  const [start, setStart] = useState<string>();
  const [matches, setMatches] = useState<Matches>();
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [opening, setOpening] = useState(false);
  const [opened, setOpened] = useState<OpenGame>();
  const [flipped, setFlipped] = useState(false);
  const target = line.at(-1)?.fen;
  useEffect(() => {
    if (!source) return;
    const controller = new AbortController();
    const { signal } = controller;
    setMatches(undefined);
    setError("");
    api.position(source, page, target, signal).then(
      (result) => {
        if (signal.aborted) return;
        if (!target) setStart(result.fen);
        setMatches(result);
      },
      (error) => {
        if (!signal.aborted) setError(message(error));
      },
    );
    return () => controller.abort();
  }, [api, source, page, target, retry]);

  if (!source)
    return <p className="notice">No reference collections available.</p>;

  function follow(next: Position[]) {
    window.scrollTo(0, 0);
    setLine(next);
    setPage(1);
  }

  async function open(collection: string, row: Matches["games"][number]) {
    setOpening(true);
    setError("");
    try {
      const game = await api.game(collection, row.number);
      if (!game.positions[row.ply]) {
        setError("The matching position is missing from this game.");
        return;
      }
      window.scrollTo(0, 0);
      setOpened({ game, match: row.ply, ply: row.ply });
    } catch (error) {
      setError(message(error));
    } finally {
      setOpening(false);
    }
  }

  const fen = opened
    ? opened.game.positions[opened.ply]?.fen
    : (target ?? start);
  const ply = opened?.ply ?? line.length;
  function jump(index: number) {
    if (opened) {
      window.scrollTo(0, 0);
      setOpened({ ...opened, ply: index });
    } else follow(line.slice(0, index));
  }

  return (
    <div className="references workspace">
      <section className="board panel" aria-label="Position">
        <div className="bar">
          {opened ? (
            <button
              type="button"
              className="back"
              onClick={() => setOpened(undefined)}
            >
              <ArrowLeft /> Back to matches
            </button>
          ) : (
            <label className="source">
              <Database />
              <select
                aria-label="Reference collection"
                value={source}
                disabled={opening}
                onChange={(event) => {
                  setSource(event.target.value);
                  setPage(1);
                }}
              >
                {collections.map(({ id, name }) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {fen && (
            <span className="turn">
              {fen.split(" ")[1] === "w" ? "White" : "Black"} to move
            </span>
          )}
        </div>
        <div
          className="diagram"
          data-piece-set="cburnett"
          data-board-palette="fjord"
        >
          {fen && (
            <ReadOnlyBoard fen={fen} bottomSide={flipped ? "black" : "white"} />
          )}
        </div>
        <div className="bar navigation">
          <IconButton
            name="Starting position"
            icon={ChevronFirst}
            disabled={!ply || opening}
            onClick={() => jump(0)}
          />
          <IconButton
            name="Previous move"
            icon={ChevronLeft}
            disabled={!ply || opening}
            onClick={() => jump(ply - 1)}
          />
          {opened ? (
            <>
              <button
                type="button"
                className="match"
                disabled={ply === opened.match}
                onClick={() => jump(opened.match)}
              >
                {ply === opened.match ? "Match" : "Go to match"}
              </button>
              <IconButton
                name="Next move"
                icon={ChevronRight}
                disabled={ply === opened.game.positions.length - 1}
                onClick={() => jump(ply + 1)}
              />
              <IconButton
                name="Last position"
                icon={ChevronLast}
                disabled={ply === opened.game.positions.length - 1}
                onClick={() => jump(opened.game.positions.length - 1)}
              />
            </>
          ) : line.length ? (
            <MoveList
              positions={line}
              ply={ply}
              jump={jump}
              disabled={opening}
            />
          ) : (
            <span className="start">Starting position</span>
          )}
          <IconButton
            name="Flip board"
            icon={FlipVertical2}
            onClick={() => setFlipped(!flipped)}
          />
        </div>
      </section>
      {opened && (
        <section className="game panel" aria-label="Reference game">
          <div className="bar">
            <h2>
              Game <span>{opened.game.result}</span>
            </h2>
            <button
              type="button"
              className="primary"
              onClick={() => analyze(opened.game)}
            >
              <NotebookPen /> Analyze game
            </button>
          </div>
          <div className="players">
            <strong>
              {opened.game.white} vs {opened.game.black}
            </strong>
            <span>{opened.game.event}</span>
          </div>
          <MoveList
            positions={opened.game.positions.slice(1)}
            ply={ply}
            jump={jump}
          />
          <details>
            <summary>Original PGN</summary>
            <pre>{opened.game.pgn}</pre>
          </details>
        </section>
      )}
      <div className="results" hidden={!!opened}>
        {error && (
          <p className="notice panel" role="alert">
            {error}{" "}
            {!matches && (
              <button type="button" onClick={() => setRetry(retry + 1)}>
                Retry
              </button>
            )}
          </p>
        )}
        {matches ? (
          <Results
            matches={matches}
            page={page}
            goTo={setPage}
            opening={opening}
            play={(move) => follow([...line, move])}
            open={(row) => void open(source, row)}
          />
        ) : (
          !error && (
            <p className="notice panel" role="status">
              Finding games…
            </p>
          )
        )}
      </div>
    </div>
  );
}

function MoveList({
  positions,
  ply,
  jump,
  disabled,
}: {
  positions: Position[];
  ply: number;
  jump: (ply: number) => void;
  disabled?: boolean;
}) {
  const active = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const move = active.current;
    const list = move?.parentElement;
    if (!move || !list) return;
    // Keep the board in view even for a move deep in a long game.
    list.scrollTop =
      move.offsetTop - (list.clientHeight - move.offsetHeight) / 2;
    list.scrollLeft =
      move.offsetLeft - (list.clientWidth - move.offsetWidth) / 2;
  }, [ply]);
  return (
    <div className="moves">
      {positions.map(({ fen, san }, index) => (
        <button
          type="button"
          key={fen}
          aria-current={index + 1 === ply}
          ref={index === Math.max(0, ply - 1) ? active : null}
          disabled={disabled || index + 1 === ply}
          onClick={() => jump(index + 1)}
        >
          {fen.split(" ")[1] === "b" && <span>{fen.split(" ")[5]}. </span>}
          {san}
        </button>
      ))}
    </div>
  );
}

const pageSize = 100;
const compact = new Intl.NumberFormat("en", {
  notation: "compact",
  maximumFractionDigits: 1,
});
function count(value: number) {
  return value >= 1_000_000
    ? compact.format(value)
    : value.toLocaleString("en");
}

export function Results({
  matches,
  page,
  goTo,
  opening,
  play,
  open,
}: {
  matches: Matches;
  page: number;
  goTo: (page: number) => void;
  opening: boolean;
  play: (move: Position) => void;
  open: (row: Matches["games"][number]) => void;
}) {
  const { moves, games, total } = matches;
  const pages = Math.ceil(total / pageSize);
  return (
    <>
      <section className="continuations panel" aria-label="Continuations">
        <div className="bar">
          <h2>Continuations</h2>
          <span>
            {moves.length} {moves.length === 1 ? "move" : "moves"}
          </span>
        </div>
        {moves.length ? (
          <div className="rows">
            <div className="moveRow columns">
              <span>Move</span>
              <span>Games</span>
              <span>White</span>
              <span>Draws</span>
              <span>Black</span>
            </div>
            {moves.map((move) => (
              <button
                className="moveRow"
                type="button"
                key={move.san}
                aria-label={`Play ${move.san}`}
                aria-description={`${move.games} games, ${move.white} white wins, ${move.draws} draws, ${move.black} black wins`}
                disabled={opening}
                onClick={() => play(move)}
              >
                <strong>{move.san}</strong>
                <span className="count" title={move.games.toLocaleString("en")}>
                  <span className="track">
                    <span style={{ width: `${(100 * move.games) / total}%` }} />
                  </span>
                  {count(move.games)}
                </span>
                <span title={move.white.toLocaleString("en")}>
                  {count(move.white)}
                </span>
                <span title={move.draws.toLocaleString("en")}>
                  {count(move.draws)}
                </span>
                <span title={move.black.toLocaleString("en")}>
                  {count(move.black)}
                </span>
              </button>
            ))}
          </div>
        ) : (
          <p className="notice">
            {total
              ? "All matching games end here."
              : "No continuations in this collection."}
          </p>
        )}
      </section>
      <section className="games panel" aria-label="Matching games">
        <div className="bar">
          <h2>
            Games <span>{total.toLocaleString("en")}</span>
          </h2>
          {opening && <span role="status">Opening…</span>}
          {pages > 1 && (
            <div className="pager">
              <IconButton
                name="Previous page"
                icon={ChevronLeft}
                disabled={opening || page === 1}
                onClick={() => goTo(page - 1)}
              />
              {page} / {pages}
              <IconButton
                name="Next page"
                icon={ChevronRight}
                disabled={opening || page === pages}
                onClick={() => goTo(page + 1)}
              />
            </div>
          )}
        </div>
        {games.length ? (
          <div className="rows">
            <div className="gameRow columns">
              <span>White</span>
              <span>Black</span>
              <span>Result</span>
              <span>Event</span>
              <span>Year</span>
            </div>
            {games.map((row) => (
              <button
                className="gameRow"
                type="button"
                key={row.number}
                disabled={opening}
                onClick={() => open(row)}
                title={`#${row.number} · ${row.white} vs ${row.black} · ${row.event}`}
              >
                <span className="truncate">{row.white}</span>
                <span className="truncate">{row.black}</span>
                <strong>{row.result}</strong>
                <span className="truncate">{row.event}</span>
                <span>{row.year ?? "–"}</span>
              </button>
            ))}
          </div>
        ) : (
          <p className="notice">No games match this position.</p>
        )}
      </section>
    </>
  );
}
