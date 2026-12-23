import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Database,
  NotebookPen,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ReadOnlyBoard } from "../board/Board";
import {
  GameNavigation,
  MoveNavigation,
  type MoveStep,
  moveSteps,
  PlayerBoard,
} from "../board/PlayerBoard";
import { ContinuationTable } from "../controls/ContinuationTable";
import { IconButton } from "../controls/IconButton";
import { ReferenceGame, referenceResult } from "../controls/ReferenceGame";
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
  /** Starts an analysis of the game at the ply on the board. */
  analyze: (game: Game, ply: number) => void;
  /** Whether the player sees this view, so that keys never move a hidden board. */
  shown: boolean;
};

type Match = Matches["games"][number];

type OpenGame = { row: Match; game: Game; ply: number };

export function References({ api, collections, analyze, shown }: Props) {
  const [source, setSource] = useState(collections[0]?.id);
  const [line, setLine] = useState<Position[]>([]);
  const [page, setPage] = useState(1);
  const [start, setStart] = useState<string>();
  const [matches, setMatches] = useState<Matches>();
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [wanted, setWanted] = useState<Match>();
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
  // Going back to the matches or asking for another game leaves this request behind, so a late
  // answer never replaces what the player chose since.
  useEffect(() => {
    if (!source || !wanted) return;
    const controller = new AbortController();
    const { signal } = controller;
    api.game(source, wanted.number, signal).then(
      (game) => {
        if (signal.aborted) return;
        setWanted(undefined);
        if (!game.positions[wanted.ply]) {
          setError("The matching position is missing from this game.");
          return;
        }
        window.scrollTo(0, 0);
        setOpened({ row: wanted, game, ply: wanted.ply });
      },
      (error) => {
        if (signal.aborted) return;
        setWanted(undefined);
        setError(message(error));
      },
    );
    return () => controller.abort();
  }, [api, source, wanted]);

  if (!source)
    return <p className="notice">No reference collections available.</p>;

  function follow(next: Position[]) {
    window.scrollTo(0, 0);
    setLine(next);
    setPage(1);
  }

  function open(row: Match) {
    setError("");
    setWanted(row);
  }

  const opening = wanted !== undefined;
  const games = matches?.games ?? [];
  const listed = opened
    ? games.findIndex(({ number }) => number === opened.row.number)
    : -1;
  const fen = opened
    ? opened.game.positions[opened.ply]?.fen
    : (target ?? start);
  const ply = opened?.ply ?? line.length;
  const bottomSide = flipped ? "black" : "white";
  function jump(index: number) {
    if (index === ply) return;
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
            <>
              <IconButton
                name="Back to matches"
                icon={ArrowLeft}
                onClick={() => {
                  setOpened(undefined);
                  setWanted(undefined);
                  setError("");
                }}
              />
              {listed >= 0 && (
                <GameNavigation
                  position={listed + 1}
                  total={games.length}
                  busy={opening}
                  browse={(direction) => {
                    const next = games[listed + direction];
                    if (next) open(next);
                  }}
                />
              )}
            </>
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
        </div>
        <div
          className="diagram"
          data-piece-set="cburnett"
          data-board-palette="fjord"
        >
          {fen && (
            <PlayerBoard
              bottomSide={bottomSide}
              turn={fen.split(" ")[1] === "w" ? "white" : "black"}
              players={{
                white: { name: opened?.game.white },
                black: { name: opened?.game.black },
              }}
              hasMoves
              navigation={
                <Navigation
                  ply={ply}
                  last={opened && opened.game.positions.length - 1}
                  busy={opening && !opened}
                  shown={shown}
                  flipped={flipped}
                  flip={() => setFlipped(!flipped)}
                  jump={jump}
                />
              }
            >
              <ReadOnlyBoard fen={fen} bottomSide={bottomSide} />
            </PlayerBoard>
          )}
        </div>
        <div className="bar line">
          {opened ? (
            <button
              type="button"
              className="match"
              disabled={ply === opened.row.ply}
              onClick={() => jump(opened.row.ply)}
            >
              {ply === opened.row.ply ? "Match" : "Go to match"}
            </button>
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
        </div>
      </section>
      {opened && (
        <section className="game panel" aria-label="Reference game">
          <div className="bar">
            <h2
              className="truncate"
              title={`${opened.game.white} – ${opened.game.black}`}
            >
              {opened.game.white} – {opened.game.black}
            </h2>
            <strong>{referenceResult(opened.game.result)}</strong>
            <button
              type="button"
              className="primary"
              onClick={() => analyze(opened.game, opened.ply)}
            >
              <NotebookPen /> Analyze game
            </button>
          </div>
          {error && (
            <p className="notice" role="alert">
              {error}
            </p>
          )}
          {opened.game.event && (
            <p className="event truncate" title={opened.game.event}>
              {opened.game.event}
            </p>
          )}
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
            open={open}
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

const keyHints = { Home: "Home", ArrowLeft: "←", ArrowRight: "→", End: "End" };

/** The move controls of the board. Its buttons and the desktop keys share their steps. */
export function Navigation({
  ply,
  last,
  busy,
  shown,
  flipped,
  flip,
  jump,
}: {
  ply: number;
  /** The last ply of an open game. The explored line has no moves ahead. */
  last: number | undefined;
  busy: boolean;
  shown: boolean;
  flipped: boolean;
  flip: () => void;
  jump: (ply: number) => void;
}) {
  const targets = {
    Home: 0,
    ArrowLeft: ply - 1,
    ArrowRight: ply + 1,
    End: last,
  };
  function step({ key, name }: MoveStep) {
    const back = key === "Home" || key === "ArrowLeft";
    const target = back || last !== undefined ? targets[key] : undefined;
    if (target === undefined) return;
    return {
      title: `${name} (${keyHints[key]})`,
      disabled: busy || (back ? !ply : ply === last),
      go: () => jump(target),
    };
  }
  // A layout effect without dependencies, so a held key always starts from the ply on screen.
  useLayoutEffect(() => {
    if (!shown) return;
    function press(event: KeyboardEvent) {
      const { target } = event;
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.shiftKey ||
        (target instanceof HTMLElement &&
          (target.isContentEditable ||
            target.closest("input, textarea, select")))
      )
        return;
      const pressed = moveSteps.find(({ key }) => key === event.key);
      const offered = pressed && step(pressed);
      if (!offered || offered.disabled) return;
      event.preventDefault();
      offered.go();
    }
    document.addEventListener("keydown", press);
    return () => document.removeEventListener("keydown", press);
  });
  return (
    <MoveNavigation
      flip={{ name: "Flip board", pressed: flipped, run: flip }}
      step={step}
    />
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
          aria-current={index + 1 === ply ? "step" : undefined}
          ref={index === Math.max(0, ply - 1) ? active : null}
          disabled={disabled}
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
  open: (row: Match) => void;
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
            <ContinuationTable
              moves={moves.map((move) => ({
                ...move,
                play: opening ? null : () => play(move),
              }))}
              total={total}
            />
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
              <ReferenceGame
                key={row.number}
                game={row}
                busy={opening}
                open={open}
              />
            ))}
          </div>
        ) : (
          <p className="notice">No games match this position.</p>
        )}
      </section>
    </>
  );
}
