import { GraduationCap } from "lucide-react";
import { useEffect, useState } from "react";
import { Entry } from "../../controls/Cards";
import cardStyles from "../../controls/Cards.module.css";
import {
  trainingResultsChanged,
  useTrainingResults,
} from "../../controls/trainingResults";
import type { TrainingAccount } from "../../generated/TrainingAccount";
import type { TrainingAccountAction } from "../../generated/TrainingAccountAction";
import { ask, errorText } from "../../ipc";
import styles from "./UserPage.module.css";

const { action: actionButton, description, name, refusal } = cardStyles;
const { answers, saving } = styles;

/** What the account keeps of the training. It shows nothing while the server can't tell. */
export function TrainingInAccount({ active }: { active: boolean }) {
  const { results } = useTrainingResults(active);
  const [training, setTraining] = useState<TrainingAccount | null>(null);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");

  useEffect(() => {
    if (!active) return;
    let current = true;
    ask({ type: "TrainingAccount", action: { type: "State" } }).then(
      ({ training }) => {
        if (current) setTraining(training);
      },
      (reason) => {
        if (current) setProblem(errorText(reason));
      },
    );
    return () => {
      current = false;
    };
  }, [active, results]);

  async function change(action: TrainingAccountAction) {
    setBusy(true);
    setProblem("");
    try {
      const { training } = await ask({ type: "TrainingAccount", action });
      setTraining(training);
      setAsking(false);
    } catch (reason) {
      setProblem(errorText(reason));
    } finally {
      // The results can be gone also when the answer after it did not arrive.
      if (action.type === "DeleteAll") trainingResultsChanged();
      setBusy(false);
    }
  }

  // Without a server that keeps results there is nothing to choose.
  if (!training && !problem) return null;
  return (
    <TrainingSaved
      training={training}
      asking={asking}
      busy={busy}
      problem={problem}
      onAsk={setAsking}
      onChange={(action) => void change(action)}
    />
  );
}

export function TrainingSaved({
  training,
  asking,
  busy,
  problem,
  onAsk,
  onChange,
}: {
  training: TrainingAccount | null;
  /** Whether the player still has to confirm that everything goes. */
  asking: boolean;
  busy: boolean;
  problem: string;
  onAsk: (asking: boolean) => void;
  onChange: (action: TrainingAccountAction) => void;
}) {
  return (
    <Entry
      icon={<GraduationCap aria-hidden="true" />}
      end={
        !asking &&
        training !== null &&
        training.bytes > 0 && (
          <button
            type="button"
            className={actionButton}
            disabled={busy}
            onClick={() => onAsk(true)}
          >
            Delete…
          </button>
        )
      }
    >
      <p className={name}>Training results</p>
      <p className={description}>
        With saving on, puzzles and opening training go on where you left off on
        every computer you sign in on.
      </p>
      {training && (
        <label className={saving}>
          <input
            type="checkbox"
            checked={training.saving}
            disabled={busy}
            onChange={({ currentTarget }) =>
              onChange({ type: "Save", saving: currentTarget.checked })
            }
          />
          Save training results in this account
        </label>
      )}
      {asking && (
        <>
          <p role="alert">
            This deletes your training results in the account, on this computer
            and on your other ones. You can't undo it.
          </p>
          <div className={answers}>
            <button
              type="button"
              className={actionButton}
              disabled={busy}
              onClick={() => onChange({ type: "DeleteAll" })}
            >
              Delete results
            </button>
            <button
              type="button"
              className={actionButton}
              disabled={busy}
              onClick={() => onAsk(false)}
            >
              Cancel
            </button>
          </div>
        </>
      )}
      {problem && (
        <p role="alert" className={refusal}>
          {problem}
        </p>
      )}
    </Entry>
  );
}
