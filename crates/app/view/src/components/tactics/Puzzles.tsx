import { use, useCallback, useEffect, useRef, useState } from "react";
import { ExerciseBoard, type PageApp } from "../../component";
import exercisePage from "../../controls/ExercisePage.module.css";
import { KnownForNow } from "../../controls/KnownForNow";
import {
  syncTrainingSoon,
  useTrainingResults,
} from "../../controls/trainingResults";
import type { ExerciseMove } from "../../generated/ExerciseMove";
import type { Puzzle } from "../../generated/Puzzle";
import type { PuzzleAnswer } from "../../generated/PuzzleAnswer";
import type { PuzzleResult } from "../../generated/PuzzleResult";
import { ask, errorText } from "../../ipc";
import { openGame, Positions } from "./Positions";
import styles from "./TacticsPage.module.css";

const { exercise, board, panel, actions } = exercisePage;
const { game } = styles;

/** The move of the player stays on the board this long before the reply. */
const replyDelay = 700;

type List = {
  path: string;
  /** Whether to show also the puzzles that the player knows for now. */
  all: boolean;
  app: PageApp;
  active: boolean;
};

export function Puzzles(list: List) {
  const { results, hold } = useTrainingResults(list.active);
  return <PuzzleList key={results} {...list} onAnswer={hold} />;
}

function PuzzleList({
  path,
  all,
  app,
  active,
  onAnswer,
}: List & { onAnswer: () => void }) {
  // The list keeps the results from before this visit.
  const [results, setResults] = useState<ReadonlyMap<number, PuzzleResult>>(
    new Map(),
  );
  const look = useCallback(
    async (from: number) => {
      const { puzzles, next, seen, known, due } = await ask({
        type: "ListPuzzles",
        path,
        from,
        all,
      });
      return { found: puzzles, next, seen, known: { count: known, due } };
    },
    [path, all],
  );
  return (
    <Positions
      active={active}
      look={look}
      waiting={(from) =>
        `Looking for puzzles from game ${from.toLocaleString("en")} on…`
      }
      none={({ count, due }) =>
        due === null ? (
          <p>
            This database has no puzzles. A puzzle is a game that starts from a
            set position and has the solution as its moves.
          </p>
        ) : (
          <KnownForNow count={count} kind="puzzle" due={due} />
        )
      }
    >
      {({ shown, next, again, pager, leftOut }) => (
        <OnePuzzle
          key={shown.number}
          path={path}
          puzzle={shown}
          last={results.get(shown.number) ?? shown.last}
          app={app}
          next={next}
          again={again}
          onAnswer={onAnswer}
          onResult={(result) => {
            setResults((earlier) => new Map(earlier).set(shown.number, result));
            syncTrainingSoon();
          }}
        >
          {pager}
          <LeftOut games={leftOut} />
        </OnePuzzle>
      )}
    </Positions>
  );
}

export function LeftOut({ games }: { games: number }) {
  if (games === 0) return null;
  return (
    <p className={game}>
      {games === 1
        ? "1 game is left out, because it has"
        : `${games.toLocaleString("en")} games are left out, because they have`}{" "}
      no set position or no solution.
    </p>
  );
}

function OnePuzzle({
  path,
  puzzle,
  last,
  app,
  next,
  again,
  onAnswer,
  onResult,
  children,
}: {
  path: string;
  puzzle: Puzzle;
  /** What the try before this one came to. */
  last: PuzzleResult | null;
  app: PageApp;
  next: (() => void) | undefined;
  /** Looks for the puzzles that are left, after the last one. */
  again: (() => void) | undefined;
  /** Hears of every move, also of one that does not decide the puzzle yet. */
  onAnswer: () => void;
  onResult: (result: PuzzleResult) => void;
  children: React.ReactNode;
}) {
  const Board = use(ExerciseBoard);
  const { number } = puzzle;
  const [found, setFound] = useState<ExerciseMove[]>([]);
  /** The position in which the player looks for the next move. */
  const [question, setQuestion] = useState(puzzle.position);
  const [position, setPosition] = useState(puzzle.position);
  const [verdict, setVerdict] = useState<Verdict>();
  const [problem, report] = useState<string>();
  const [before] = useState(last);
  const [missed, miss] = useState(false);
  // The first try is saved, so a second answer waits until the first is judged.
  const judging = useRef(false);
  const [busy, setBusy] = useState(false);

  const answer = useCallback(
    async (played: ExerciseMove | null) => {
      if (judging.current) return;
      judging.current = true;
      onAnswer();
      setBusy(true);
      report(undefined);
      try {
        const { answer } = await ask({
          type: "AnswerPuzzle",
          path,
          number,
          found,
          played,
          missed,
        });
        setVerdict({ answer, found: played !== null });
        const over = answer.type === "Solved";
        const wrong = answer.type === "Wrong" || played === null;
        if (!missed && (over || wrong)) onResult(wrong ? "Missed" : "Solved");
        if (wrong) miss(true);
        if (answer.type === "Wrong") setPosition({ ...question });
        else if (over) setPosition({ ...answer.position, legalMoves: [] });
        else {
          setPosition({ ...answer.after, legalMoves: [] });
          setQuestion(answer.position);
          if (played) setFound([...found, played]);
        }
      } catch (cause) {
        report(errorText(cause));
        setPosition({ ...question });
      } finally {
        judging.current = false;
        setBusy(false);
      }
    },
    [path, number, found, question, missed, onAnswer, onResult],
  );
  const onMove = useCallback(
    (move: ExerciseMove) => void answer(move),
    [answer],
  );
  // A later answer keeps the reply off the board.
  useEffect(() => {
    if (verdict?.answer.type !== "Reply") return;
    const { position } = verdict.answer;
    const reply = setTimeout(() => setPosition(position), replyDelay);
    return () => clearTimeout(reply);
  }, [verdict]);

  return (
    <div className={exercise}>
      <div className={board}>
        {Board && (
          <Board
            position={position}
            bottomSide={puzzle.position.turn}
            onMove={onMove}
          />
        )}
      </div>
      <section className={panel} aria-label="Puzzle">
        <PuzzleTask puzzle={puzzle} last={before} verdict={verdict} />
        {problem && <p role="alert">{problem}</p>}
        <div className={actions}>
          {verdict?.answer.type === "Solved" ? (
            <button
              type="button"
              className="actionButton"
              disabled={!next && !again}
              onClick={next ?? again}
            >
              {again ? "Start again" : "Next position"}
            </button>
          ) : (
            <button
              type="button"
              className="actionButton"
              disabled={busy}
              onClick={() => void answer(null)}
            >
              Show solution
            </button>
          )}
          <button
            type="button"
            className="actionButton"
            onClick={async () => {
              report(undefined);
              report(await openGame(app, { path, number, ply: 0 }));
            }}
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
  answer: PuzzleAnswer;
  /** Whether the answer is to a move, not to a player who gave up. */
  found: boolean;
};

function verdictText({ answer: { type, notation }, found }: Verdict) {
  if (type === "Wrong")
    return `${notation} is not in the solution. Try another move.`;
  if (type === "Reply") return `${notation} is right. Find the next move.`;
  return found
    ? `${notation} is right. You solved it.`
    : `${notation} was the move.`;
}

export function PuzzleTask({
  puzzle: { name, number, task, position },
  last,
  verdict,
}: {
  puzzle: Puzzle;
  last: PuzzleResult | null;
  verdict: Verdict | undefined;
}) {
  const answer = verdict?.answer;
  return (
    <>
      <h2>{position.turn === "white" ? "White" : "Black"} to move</h2>
      <p>{task || "Find the solution."}</p>
      <p className={game}>
        {name && `${name} · `}Game {number.toLocaleString("en")}
      </p>
      {last && (
        <p className={game}>
          You {last === "Solved" ? "solved" : "missed"} this one last time.
        </p>
      )}
      <p
        role="status"
        data-verdict={answer && (answer.type === "Wrong" ? "wrong" : "right")}
      >
        {verdict && verdictText(verdict)}
      </p>
      {answer?.type === "Solved" && <p>{answer.solution}</p>}
    </>
  );
}
