import { ArrowLeft } from "lucide-react";
import { use, useCallback, useEffect, useRef, useState } from "react";
import { ExerciseBoard } from "../../component";
import exercisePage from "../../controls/ExercisePage.module.css";
import { IconButton } from "../../controls/IconButton";
import type { ExerciseMove } from "../../generated/ExerciseMove";
import type { ExercisePosition } from "../../generated/ExercisePosition";
import type { Side } from "../../generated/Side";
import type { Training } from "../../generated/Training";
import type { TrainingAnswer } from "../../generated/TrainingAnswer";
import type { TrainingStep } from "../../generated/TrainingStep";
import { ask, errorText } from "../../ipc";

const { page, choices, exercise, board, panel, actions } = exercisePage;

/** The move of the player stays on the board this long before the reply. */
const replyDelay = 700;

export function RepertoireTraining({
  path,
  name,
  bothColors,
  close,
}: {
  path: string;
  name: string;
  bothColors: boolean;
  close: () => void;
}) {
  const [side, play] = useState<Side | null>(null);
  return (
    <div className={page}>
      <div className={choices}>
        <IconButton
          name="Back to the repertoires"
          icon={ArrowLeft}
          onClick={close}
        />
        <h2>{name}</h2>
        {bothColors && (
          <label>
            Play
            <select
              value={side ?? ""}
              onChange={({ target: { value } }) =>
                play(value === "white" || value === "black" ? value : null)
              }
            >
              <option value="">Both colors</option>
              <option value="white">White</option>
              <option value="black">Black</option>
            </select>
          </label>
        )}
      </div>
      <Questions key={side} path={path} side={side} />
    </div>
  );
}

function Questions({ path, side }: { path: string; side: Side | null }) {
  const [training, setTraining] = useState<Training>();
  const [problem, report] = useState<string>();
  const [verdict, setVerdict] = useState<Verdict>();
  const [round, setRound] = useState(0);

  const start = useCallback(() => {
    let current = true;
    report(undefined);
    ask({ type: "TrainRepertoire", path, side }).then(
      ({ training }) => {
        if (current) setTraining(training);
      },
      (cause) => {
        if (current) report(errorText(cause));
      },
    );
    return () => {
      current = false;
    };
  }, [path, side]);
  useEffect(start, [start]);

  if (!training)
    return (
      problem && (
        <p role="alert">
          {problem}{" "}
          <button type="button" className="actionButton" onClick={start}>
            Try again
          </button>
        </p>
      )
    );
  if (training.next.type === "Done")
    return (
      <NothingLeft positions={training.positions} due={training.next.due} />
    );
  return (
    <Question
      key={round}
      path={path}
      side={side}
      training={training}
      question={training.next}
      earlier={verdict}
      onNext={(next, last) => {
        setTraining(next);
        setVerdict(last);
        setRound(round + 1);
      }}
    />
  );
}

export function NothingLeft({
  positions,
  due,
}: {
  positions: number;
  due: number | null;
}) {
  if (due === null)
    return <p>This repertoire has no moves to train for this side.</p>;
  const day = new Date(due * 1000).toLocaleString("en", {
    weekday: "long",
    day: "numeric",
    month: "long",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  return (
    <p role="status">
      {positions === 1
        ? "You know the only position"
        : `You know all ${positions.toLocaleString("en")} positions`}{" "}
      for now. The next one comes back on {day}.
    </p>
  );
}

type Question = Extract<TrainingStep, { type: "Question" }>;
export type Verdict = {
  answer: TrainingAnswer;
  /** Whether the answer is to a move, not to a player who gave up. */
  found: boolean;
};

function Question({
  path,
  side,
  training,
  question,
  earlier,
  onNext,
}: {
  path: string;
  side: Side | null;
  training: Training;
  question: Question;
  /** The verdict on the move before the reply. */
  earlier: Verdict | undefined;
  onNext: (next: Training, last?: Verdict) => void;
}) {
  const Board = use(ExerciseBoard);
  const [position, setPosition] = useState<ExercisePosition>(question.position);
  const [verdict, setVerdict] = useState<Verdict>();
  const [missed, miss] = useState(false);
  const [problem, report] = useState<string>();
  // Each answer is saved, so a second one waits until the first is judged.
  const judging = useRef(false);
  const [busy, setBusy] = useState(false);
  const { key } = question;

  const answer = useCallback(
    async (played: ExerciseMove | null) => {
      if (judging.current) return;
      judging.current = true;
      setBusy(true);
      report(undefined);
      try {
        const { answer } = await ask({
          type: "AnswerTraining",
          training: { path, side },
          key,
          played,
          missed,
        });
        setVerdict({ answer, found: played !== null });
        if (answer.type === "Wrong" || played === null) miss(true);
        setPosition(
          answer.type === "Right"
            ? { ...answer.position, legalMoves: [] }
            : { ...question.position },
        );
      } catch (cause) {
        report(errorText(cause));
        setPosition({ ...question.position });
      } finally {
        judging.current = false;
        setBusy(false);
      }
    },
    [path, side, key, missed, question],
  );
  const onMove = useCallback(
    (move: ExerciseMove) => void answer(move),
    [answer],
  );

  const next =
    verdict?.answer.type === "Right" ? verdict.answer.training : undefined;
  // After a miss the player reads the answer first and goes on with the button.
  const goesOn = missed ? undefined : next;
  useEffect(() => {
    if (!goesOn) return;
    const reply = setTimeout(() => onNext(goesOn, verdict), replyDelay);
    return () => clearTimeout(reply);
  }, [goesOn, verdict, onNext]);

  return (
    <div className={exercise}>
      <div className={board}>
        {Board && (
          <Board
            position={position}
            bottomSide={question.position.turn}
            onMove={onMove}
          />
        )}
      </div>
      <section className={panel} aria-label="Training">
        <Task
          question={question}
          left={next ? next.left : training.left}
          positions={training.positions}
          verdict={verdict ?? earlier}
        />
        {problem && <p role="alert">{problem}</p>}
        <div className={actions}>
          {next ? (
            missed && (
              <button
                type="button"
                className="actionButton"
                onClick={() => onNext(next)}
              >
                Continue
              </button>
            )
          ) : (
            <button
              type="button"
              className="actionButton"
              disabled={busy}
              onClick={() => void answer(null)}
            >
              Show move
            </button>
          )}
        </div>
      </section>
    </div>
  );
}

function verdictText({ answer, found }: Verdict) {
  if (answer.type === "Wrong")
    return `${answer.notation} is not in your repertoire. Try another move.`;
  const { notation, others } = answer;
  const right = found
    ? `${notation} is right.`
    : `Your repertoire plays ${notation}.`;
  return others.length ? `${right} It also has ${others.join(", ")}.` : right;
}

export function Task({
  question: { line, position },
  left,
  positions,
  verdict,
}: {
  question: Question;
  left: number;
  positions: number;
  verdict: Verdict | undefined;
}) {
  return (
    <>
      <h2>{position.turn === "white" ? "White" : "Black"} to move</h2>
      <p>{line || "The start of your repertoire."}</p>
      <p>
        {left.toLocaleString("en")} of {positions.toLocaleString("en")}{" "}
        positions left
      </p>
      <p
        role="status"
        data-verdict={
          verdict && (verdict.answer.type === "Right" ? "right" : "wrong")
        }
      >
        {verdict && verdictText(verdict)}
      </p>
    </>
  );
}
