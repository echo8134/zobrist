import {
  use,
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { ExerciseBoard, LibraryRevision, type PageApp } from "../../component";
import exercisePage from "../../controls/ExercisePage.module.css";
import type { DatabaseEntry } from "../../generated/DatabaseEntry";
import type { Exercise } from "../../generated/Exercise";
import type { ExerciseAnswer } from "../../generated/ExerciseAnswer";
import type { ExerciseMove } from "../../generated/ExerciseMove";
import { ask, errorText } from "../../ipc";
import { openGame, Positions } from "./Positions";
import { Puzzles } from "./Puzzles";
import styles from "./TacticsPage.module.css";

const { page, choices, exercise, board, panel, actions } = exercisePage;
const { game, lines } = styles;

/** The names from Files, or paths where two databases have the same name. */
export function databaseChoices(
  entries: readonly DatabaseEntry[],
  titles: Record<string, string>,
) {
  const named = entries.map(({ path, name }) => ({
    path,
    name: titles[path] || name.replace(/\.zobrist$/i, ""),
  }));
  return named.map((entry) =>
    named.some((other) => other !== entry && other.name === entry.name)
      ? { ...entry, name: entry.path }
      : entry,
  );
}

/** The database that Files asked to solve, until the page takes it. */
let toSolve: string | undefined;
const listeners = new Set<() => void>();
export function solveMistakes(path: string | undefined) {
  toSolve = path;
  for (const notify of listeners) notify();
}
function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}

async function readDatabases() {
  const [{ entries }, { cards }] = await Promise.all([
    ask({ type: "ListDatabases" }),
    ask({ type: "LibraryCards" }),
  ]);
  const titles = Object.entries(cards).map(([path, card]) => [
    path,
    card?.title ?? "",
  ]);
  return databaseChoices(entries, Object.fromEntries(titles));
}

export function TacticsPage({
  app,
  active,
}: {
  app: PageApp;
  active: boolean;
}) {
  const library = use(LibraryRevision);
  const [databases, setDatabases] = useState<
    { path: string; name: string }[] | string
  >();
  const [path, setPath] = useState("");
  const [kind, setKind] = useState<Kind>();
  const asked = useSyncExternalStore(subscribe, () => toSolve);
  useEffect(() => {
    if (!active || !asked) return;
    setPath(asked);
    setKind("mistakes");
    solveMistakes(undefined);
  }, [active, asked]);

  // Files or an analysis may have changed the list since the last visit.
  useEffect(() => {
    if (!active) return;
    let current = true;
    void readDatabases()
      .catch(errorText)
      .then((next) => {
        if (current) setDatabases(next);
      });
    return () => {
      current = false;
    };
  }, [active, library]);

  if (databases === undefined) return null;
  if (typeof databases === "string")
    return (
      <div className={page}>
        <p role="alert">{databases}</p>
      </div>
    );
  if (!databases.length)
    return (
      <div className={page}>
        <p>Open or create a database in Files first.</p>
      </div>
    );
  // A database that left Files is no longer chosen.
  const chosen = databases.some((entry) => entry.path === path) ? path : "";
  const select = (
    <label>
      Database
      <select
        value={chosen}
        onChange={(event) => {
          setPath(event.target.value);
          setKind(undefined);
        }}
      >
        <option value="" disabled>
          Choose database
        </option>
        {databases.map(({ path, name }) => (
          <option key={path} value={path} title={path}>
            {name}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <div className={page}>
      {chosen ? (
        <Contents
          key={chosen}
          path={chosen}
          kind={kind}
          setKind={setKind}
          app={app}
          active={active}
        >
          {select}
        </Contents>
      ) : (
        <>
          <div className={choices}>{select}</div>
          <p>
            Choose a database with analysed games. You get the positions in
            which a move was marked as a mistake, and you look for a better one.
          </p>
          <p>
            Or choose a database of puzzles. Each of its games starts from a set
            position and has the solution as its moves.
          </p>
        </>
      )}
    </div>
  );
}

type Kind = "puzzles" | "mistakes";

/**
 * Asks what to solve and whose mistakes to show. A database that starts with a puzzle shows
 * puzzles first, and any other the mistakes of its owner.
 */
function Contents({
  path,
  kind,
  setKind,
  app,
  active,
  children,
}: {
  path: string;
  /** The choice of the player, if there is one. */
  kind: Kind | undefined;
  setKind: (kind: Kind) => void;
  app: PageApp;
  active: boolean;
  children: React.ReactNode;
}) {
  const library = use(LibraryRevision);
  const [players, setPlayers] = useState<string[]>();
  const [player, choose] = useState<string | null>(null);
  const [startsWithPuzzle, setStartsWithPuzzle] = useState(false);
  const [allPuzzles, showAllPuzzles] = useState(false);
  const [problem, report] = useState<string>();

  const receive = useEffectEvent((names: string[], owner: string | null) => {
    if (players === undefined) choose(owner);
    // The list holds only the names with the most games.
    const missing = player !== null && !names.includes(player);
    setPlayers(missing ? [...names, player] : names);
    report(undefined);
  });
  // Games may have been added since the last visit.
  useEffect(() => {
    if (!active) return;
    let current = true;
    ask({ type: "ListExercisePlayers", path }).then(
      ({ players, owner, puzzles }) => {
        if (!current) return;
        receive(players, owner);
        setStartsWithPuzzle(puzzles);
      },
      (cause) => {
        if (current) report(errorText(cause));
      },
    );
    return () => {
      current = false;
    };
  }, [path, active, library]);

  const solving = kind ?? (startsWithPuzzle ? "puzzles" : "mistakes");
  return (
    <>
      <div className={choices}>
        {children}
        {players && (
          <label>
            Solve
            <select
              value={solving}
              onChange={({ target: { value } }) =>
                setKind(value === "puzzles" ? value : "mistakes")
              }
            >
              <option value="puzzles">Puzzles</option>
              <option value="mistakes">Marked mistakes</option>
            </select>
          </label>
        )}
        {players && solving === "puzzles" && (
          <label>
            Show
            <select
              value={allPuzzles ? "all" : "left"}
              onChange={({ target: { value } }) =>
                showAllPuzzles(value === "all")
              }
            >
              <option value="left">Left to solve</option>
              <option value="all">All puzzles</option>
            </select>
          </label>
        )}
        {players && solving === "mistakes" && (
          <label>
            Mistakes by
            <select
              value={player ?? ""}
              onChange={(event) => choose(event.target.value || null)}
            >
              <option value="">Both sides</option>
              {players.map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          </label>
        )}
      </div>
      {problem && <p role="alert">{problem}</p>}
      {players && solving === "puzzles" && (
        <Puzzles
          key={String(allPuzzles)}
          path={path}
          all={allPuzzles}
          app={app}
          active={active}
        />
      )}
      {players && solving === "mistakes" && (
        <Exercises
          key={player}
          path={path}
          player={player}
          app={app}
          active={active}
        />
      )}
    </>
  );
}

function Exercises({
  path,
  player,
  app,
  active,
}: {
  path: string;
  player: string | null;
  app: PageApp;
  active: boolean;
}) {
  const look = useCallback(
    async (from: number) => {
      const answer = await ask({ type: "ListExercises", path, player, from });
      return { found: answer.exercises, next: answer.next };
    },
    [path, player],
  );
  return (
    <Positions
      active={active}
      look={look}
      waiting={(from) =>
        `Looking for mistakes from game ${from.toLocaleString("en")} on…`
      }
      none={() => <NoMistakes player={player} />}
    >
      {({ shown, next, pager }) => (
        <OneExercise
          key={`${shown.number}-${shown.ply}`}
          path={path}
          exercise={shown}
          app={app}
          next={next}
        >
          {pager}
        </OneExercise>
      )}
    </Positions>
  );
}

export function NoMistakes({ player }: { player: string | null }) {
  return (
    <p>
      This database has no marked mistakes{player && ` by ${player}`}. To mark
      them, open the database, select games, choose “Analyse selected games…”
      from the menu of a game and turn on “Mark mistakes”.
    </p>
  );
}

function OneExercise({
  path,
  exercise: shown,
  app,
  next,
  children,
}: {
  path: string;
  exercise: Exercise;
  app: PageApp;
  next: (() => void) | undefined;
  children: React.ReactNode;
}) {
  const Board = use(ExerciseBoard);
  const { number, ply } = shown;
  const [position, setPosition] = useState(shown.position);
  const [verdict, setVerdict] = useState<Verdict>();
  const [problem, report] = useState<string>();
  // Only the latest question counts: a move can be on its way when the player gives up.
  const asked = useRef(0);

  const answer = useCallback(
    async (played: ExerciseMove | null) => {
      asked.current += 1;
      const question = asked.current;
      report(undefined);
      try {
        const { answer } = await ask({
          type: "AnswerExercise",
          path,
          number,
          ply,
          played,
        });
        if (question !== asked.current) return;
        setVerdict({ answer, found: played !== null });
        setPosition(
          answer.type === "Solution"
            ? { ...answer.position, legalMoves: [] }
            : { ...shown.position },
        );
      } catch (cause) {
        if (question !== asked.current) return;
        report(errorText(cause));
        setPosition({ ...shown.position });
      }
    },
    [path, number, ply, shown],
  );
  const onMove = useCallback(
    (move: ExerciseMove) => void answer(move),
    [answer],
  );

  async function open() {
    report(undefined);
    report(await openGame(app, { path, number, ply }));
  }

  return (
    <div className={exercise}>
      <div className={board}>
        {Board && (
          <Board
            position={position}
            bottomSide={shown.position.turn}
            onMove={onMove}
          />
        )}
      </div>
      <section className={panel} aria-label="Exercise">
        <Task exercise={shown} verdict={verdict} />
        {problem && <p role="alert">{problem}</p>}
        <div className={actions}>
          {verdict?.answer.type === "Solution" ? (
            <button
              type="button"
              className="actionButton"
              disabled={!next}
              onClick={next}
            >
              Next position
            </button>
          ) : (
            <button
              type="button"
              className="actionButton"
              onClick={() => void answer(null)}
            >
              Show solution
            </button>
          )}
          <button
            type="button"
            className="actionButton"
            onClick={() => void open()}
          >
            Open game
          </button>
        </div>
        {children}
      </section>
    </div>
  );
}

type Verdict = {
  answer: ExerciseAnswer;
  /** Whether the answer is to a move, not to a player who gave up. */
  found: boolean;
};

function verdictText({ answer, found }: Verdict) {
  switch (answer.type) {
    case "Solution":
      return found
        ? `${answer.notation} is right.`
        : `${answer.notation} was better.`;
    case "Mistake":
      return "That is the move from the game. Try another one.";
    case "Other":
      return `${answer.notation} is not marked as better here. Try another move.`;
  }
}

export function Task({
  exercise: { white, black, date, number, mistake, position },
  verdict,
}: {
  exercise: Exercise;
  verdict: Verdict | undefined;
}) {
  const answer = verdict?.answer;
  return (
    <>
      <h2>{position.turn === "white" ? "White" : "Black"} to move</h2>
      <p>
        The game went <strong>{mistake}</strong>. Find a better move.
      </p>
      <p className={game}>
        {white} – {black}
        <br />
        {date && `${date} · `}Game {number.toLocaleString("en")}
      </p>
      <p
        role="status"
        data-verdict={
          answer && (answer.type === "Solution" ? "right" : "wrong")
        }
      >
        {verdict && verdictText(verdict)}
      </p>
      {answer?.type === "Solution" && (
        <ul className={lines} aria-label="Better lines">
          {answer.lines.map(({ moves, evaluation }) => (
            <li key={moves}>
              {evaluation && <strong>{evaluation}</strong>} {moves}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
