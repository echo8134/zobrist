import { use, useCallback, useEffect, useRef, useState } from "react";
import { ExerciseBoard, type PageApp } from "../../component";
import exercisePage from "../../controls/ExercisePage.module.css";
import type { ExerciseMove } from "../../generated/ExerciseMove";
import type { Puzzle } from "../../generated/Puzzle";
import type { PuzzleAnswer } from "../../generated/PuzzleAnswer";
import { ask, errorText } from "../../ipc";
import { openGame, Positions } from "./Positions";
import styles from "./TacticsPage.module.css";

const { exercise, board, panel, actions } = exercisePage;
const { game } = styles;

/** The move of the player stays on the board this long before the reply. */
const replyDelay = 700;

export function Puzzles({
  path,
  app,
  active,
}: {
  path: string;
  app: PageApp;
  active: boolean;
}) {
  const look = useCallback(
    async (from: number) => {
      const answer = await ask({ type: "ListPuzzles", path, from });
      return { found: answer.puzzles, next: answer.next, seen: answer.seen };
    },
    [path],
  );
  return (
    <Positions
      active={active}
      look={look}
      waiting={(from) =>
        `Looking for puzzles from game ${from.toLocaleString("en")} on…`
      }
      none={
        <p>
          This database has no puzzles. A puzzle is a game that starts from a
          set position and has the solution as its moves.
        </p>
      }
    >
      {({ shown, next, pager, leftOut }) => (
        <OnePuzzle
          key={shown.number}
          path={path}
          puzzle={shown}
          app={app}
          next={next}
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
  app,
  next,
  children,
}: {
  path: string;
  puzzle: Puzzle;
  app: PageApp;
  next: (() => void) | undefined;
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
  // Only the latest question counts: a move can be on its way when the player gives up.
  const asked = useRef(0);

  const answer = useCallback(
    async (played: ExerciseMove | null) => {
      asked.current += 1;
      const latest = asked.current;
      report(undefined);
      try {
        const { answer } = await ask({
          type: "AnswerPuzzle",
          path,
          number,
          found,
          played,
        });
        if (latest !== asked.current) return;
        setVerdict({ answer, found: played !== null });
        if (answer.type === "Wrong") setPosition({ ...question });
        else if (answer.type === "Solved")
          setPosition({ ...answer.position, legalMoves: [] });
        else {
          setPosition({ ...answer.after, legalMoves: [] });
          setQuestion(answer.position);
          if (played) setFound([...found, played]);
        }
      } catch (cause) {
        if (latest !== asked.current) return;
        report(errorText(cause));
        setPosition({ ...question });
      }
    },
    [path, number, found, question],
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
        <PuzzleTask puzzle={puzzle} verdict={verdict} />
        {problem && <p role="alert">{problem}</p>}
        <div className={actions}>
          {verdict?.answer.type === "Solved" ? (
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
  verdict,
}: {
  puzzle: Puzzle;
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
