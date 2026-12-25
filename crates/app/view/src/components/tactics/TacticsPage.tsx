import { ChevronLeft, ChevronRight } from "lucide-react";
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
import { IconButton } from "../../controls/IconButton";
import type { DatabaseEntry } from "../../generated/DatabaseEntry";
import type { Exercise } from "../../generated/Exercise";
import type { ExerciseAnswer } from "../../generated/ExerciseAnswer";
import type { ExerciseMove } from "../../generated/ExerciseMove";
import { ask, errorText } from "../../ipc";
import styles from "./TacticsPage.module.css";

const { page, choices, exercise, board, panel, actions } = exercisePage;
const { game, lines, pager } = styles;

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
  const [path, choose] = useState("");
  const asked = useSyncExternalStore(subscribe, () => toSolve);
  useEffect(() => {
    if (!active || !asked) return;
    choose(asked);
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
      <select value={chosen} onChange={(event) => choose(event.target.value)}>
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
        <Players key={chosen} path={chosen} app={app} active={active}>
          {select}
        </Players>
      ) : (
        <>
          <div className={choices}>{select}</div>
          <p>
            Choose a database with analysed games. You get the positions in
            which a move was marked as a mistake, and you look for a better one.
          </p>
        </>
      )}
    </div>
  );
}

/** Asks whose mistakes to show. The owner of the database is chosen at the start. */
function Players({
  path,
  app,
  active,
  children,
}: {
  path: string;
  app: PageApp;
  active: boolean;
  children: React.ReactNode;
}) {
  const library = use(LibraryRevision);
  const [players, setPlayers] = useState<string[]>();
  const [player, choose] = useState<string | null>(null);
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
      ({ players, owner }) => {
        if (current) receive(players, owner);
      },
      (cause) => {
        if (current) report(errorText(cause));
      },
    );
    return () => {
      current = false;
    };
  }, [path, active, library]);

  return (
    <>
      <div className={choices}>
        {children}
        {players && (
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
      {players && (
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
  const library = use(LibraryRevision);
  const [found, setFound] = useState<Exercise[]>([]);
  const [next, setNext] = useState<number | null>(1);
  const [index, goTo] = useState(0);
  const [problem, report] = useState<string>();
  const shown = found[index];
  // The next games are read while the player still solves the last known position.
  const wanted = active && problem === undefined && index >= found.length - 1;

  const lookAgain = useEffectEvent(() => {
    if (next === null) setNext((found.at(-1)?.number ?? 0) + 1);
  });
  // A database only grows at its end, so the positions found so far stay.
  useEffect(() => {
    if (active) lookAgain();
  }, [active, library]);

  useEffect(() => {
    if (!wanted || next === null) return;
    let current = true;
    ask({ type: "ListExercises", path, player, from: next }).then(
      (answer) => {
        if (!current) return;
        setFound((earlier) => [...earlier, ...answer.exercises]);
        setNext(answer.next);
      },
      (cause) => {
        if (current) report(errorText(cause));
      },
    );
    return () => {
      current = false;
    };
  }, [wanted, next, path, player, library]);

  const alert = problem && (
    <p role="alert">
      {problem}{" "}
      <button
        type="button"
        className="actionButton"
        onClick={() => report(undefined)}
      >
        Try again
      </button>
    </p>
  );
  if (!shown)
    return (
      alert ||
      (next === null ? (
        <NoMistakes player={player} />
      ) : (
        <p role="status">
          Looking for mistakes from game {next.toLocaleString("en")} on…
        </p>
      ))
    );
  return (
    <>
      {alert}
      <OneExercise
        key={`${shown.number}-${shown.ply}`}
        path={path}
        exercise={shown}
        app={app}
        next={index + 1 < found.length ? () => goTo(index + 1) : undefined}
      >
        <nav className={pager} aria-label="Positions">
          <IconButton
            name="Previous position"
            icon={ChevronLeft}
            disabled={index === 0}
            onClick={() => goTo(index - 1)}
          />
          <span>
            {(index + 1).toLocaleString("en")} of{" "}
            {found.length.toLocaleString("en")}
            {next !== null && "+"}
          </span>
          <IconButton
            name="Skip to next position"
            icon={ChevronRight}
            disabled={index + 1 >= found.length}
            onClick={() => goTo(index + 1)}
          />
        </nav>
      </OneExercise>
    </>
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
    const stillHere = app.followSelection();
    const target = { path, number, ply };
    report(undefined);
    try {
      const { answer } = await ask({ type: "OpenDatabaseGame", ...target });
      if (answer.type === "Refusal")
        report(answer.system ?? `Game ${number} could not be opened.`);
      else
        app.openOnBoard({
          game: answer.game,
          picture: answer.picture,
          databaseTarget: target,
          background: !stillHere(),
        });
    } catch (cause) {
      report(errorText(cause));
    }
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
