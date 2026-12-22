import {
  ArrowLeft,
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Database,
  NotebookPen,
} from "lucide-react";
import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { ReadOnlyBoard } from "../board/Board";
import { ContinuationTable } from "../controls/ContinuationTable";
import { IconButton } from "../controls/IconButton";
import { ReferenceGame } from "../controls/ReferenceGame";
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
  /** Whether the player sees this view, so that keys never move a hidden board. */
  shown: boolean;
};

type OpenGame = { game: Game; match: number; ply: number };

export function References({ api, collections, analyze, shown }: Props) {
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
        <Navigation
          ply={ply}
          last={opened && opened.game.positions.length - 1}
          busy={opening}
          shown={shown}
          flipped={flipped}
          flip={() => setFlipped(!flipped)}
          jump={jump}
        >
          {opened ? (
            <button
              type="button"
              className="match"
              disabled={ply === opened.match}
              onClick={() => jump(opened.match)}
            >
              {ply === opened.match ? "Match" : "Go to match"}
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
        </Navigation>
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

/** The steps of the board bar. Its buttons and the desktop keys share them. */
export function Navigation({
  ply,
  last,
  busy,
  shown,
  flipped,
  flip,
  jump,
  children,
}: {
  ply: number;
  /** The last ply of an open game. The explored line has no moves ahead. */
  last: number | undefined;
  busy: boolean;
  shown: boolean;
  flipped: boolean;
  flip: () => void;
  jump: (ply: number) => void;
  children: ReactNode;
}) {
  const back = [
    {
      key: "Home",
      hint: "Home",
      name: "Starting position",
      icon: ChevronsLeft,
      target: 0,
    },
    {
      key: "ArrowLeft",
      hint: "←",
      name: "Previous move",
      icon: ChevronLeft,
      target: ply - 1,
    },
  ].map((step) => ({ ...step, disabled: busy || !ply }));
  const forward =
    last === undefined
      ? []
      : [
          {
            key: "ArrowRight",
            hint: "→",
            name: "Next move",
            icon: ChevronRight,
            target: ply + 1,
          },
          {
            key: "End",
            hint: "End",
            name: "End of line",
            icon: ChevronsRight,
            target: last,
          },
        ].map((step) => ({ ...step, disabled: busy || ply === last }));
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
      const step = [...back, ...forward].find(({ key }) => key === event.key);
      if (!step || step.disabled) return;
      event.preventDefault();
      jump(step.target);
    }
    document.addEventListener("keydown", press);
    return () => document.removeEventListener("keydown", press);
  });
  const button = (step: (typeof back)[number]) => (
    <IconButton
      key={step.key}
      name={step.name}
      title={`${step.name} (${step.hint})`}
      icon={step.icon}
      disabled={step.disabled}
      onClick={() => jump(step.target)}
    />
  );
  return (
    <div className="bar navigation">
      {back.map(button)}
      {children}
      {forward.map(button)}
      <IconButton
        name="Flip board"
        icon={ArrowUpDown}
        pressed={flipped}
        onClick={flip}
      />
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
