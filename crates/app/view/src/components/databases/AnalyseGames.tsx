import { LoaderCircle } from "lucide-react";
import { useCallback, useEffect, useId, useState } from "react";
import collection from "../../controls/CollectionPage.module.css";
import type { AnalysedRow } from "../../generated/AnalysedRow";
import type { GameAnalysis } from "../../generated/GameAnalysis";
import { ask, errorText } from "../../ipc";
import styles from "./AnalyseGames.module.css";

const { button, confirmation, confirmationActions, confirmButton } = collection;
const { pathText, refusal, title } = collection;
const { choices, spinner, strip, position, results, resultList, loss } = styles;

const paces = [
  [200, "Quick", "0.2 seconds"],
  [1000, "Standard", "1 second"],
  [5000, "Thorough", "5 seconds"],
] as const;

const count = (games: number) => (games === 1 ? "1 game" : `${games} games`);
const fileName = (path: string) =>
  path.replace(/^.*[\\/]/, "").replace(/\.zobrist$/i, "");

export function timeLeft(seconds: number) {
  const minutes = Math.round(seconds / 60);
  if (minutes < 1) return "less than a minute left";
  if (minutes < 60) return `about ${minutes} min left`;
  const hours = Math.floor(minutes / 60);
  return `about ${hours} h ${minutes % 60} min left`;
}

function heading({ games, finished, end }: GameAnalysis) {
  if (!end) return `Analysing ${count(games)}`;
  if (end.type === "Failed") return "The analysis failed";
  if (end.type === "Stopped") return "Analysis stopped";
  return finished.length === games
    ? `${count(games)} analysed`
    : `${finished.length} of ${count(games)} analysed`;
}

function Losses({ rows }: { rows: AnalysedRow[] }) {
  return (
    <div className={results}>
      <table className={resultList} aria-label="Analysed games">
        <thead>
          <tr>
            <th scope="col">White</th>
            <th scope="col" className={loss} title="Average centipawn loss">
              Loss
            </th>
            <th scope="col">Black</th>
            <th scope="col" className={loss} title="Average centipawn loss">
              Loss
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.number}>
              <td>{row.white}</td>
              <td className={loss}>{row.white_loss ?? "–"}</td>
              <td>{row.black}</td>
              <td className={loss}>{row.black_loss ?? "–"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The state of an analysis that has started. Everything in it comes from Rust. */
export function AnalysisReport({ analysis }: { analysis: GameAnalysis }) {
  const { games, positions, done, finished, end } = analysis;
  return (
    <>
      {!end && (
        <div className={position}>
          <progress
            aria-label="Positions analysed"
            value={done}
            max={positions || 1}
          />
          <p role="status">
            {positions
              ? `Game ${Math.min(finished.length + 1, games)} of ${games} · ${timeLeft(analysis.seconds_left)}`
              : "Starting the engine…"}
          </p>
        </div>
      )}
      {end?.type === "Failed" && (
        <p role="alert" className={refusal}>
          {end.message}
        </p>
      )}
      {end?.type === "Stopped" && (
        <p>No game was finished, so there is no new database.</p>
      )}
      {end?.type === "Saved" && end.failure && (
        <p role="alert" className={refusal}>
          The engine did not reach the other games. {end.failure}
        </p>
      )}
      {finished.length > 0 && (
        <>
          <Losses rows={finished} />
          <p className={pathText}>
            Loss is what a side gave away per move on average, in hundredths of
            a pawn. Lower is better.
          </p>
        </>
      )}
      {end?.type === "Saved" && (
        <p className={pathText}>Saved in {analysis.destination}</p>
      )}
    </>
  );
}

/**
 * The window for the games chosen in a list, and a line on the page while the window is hidden.
 * Rust keeps the analysis, so it goes on when this page closes and any database shows it again.
 */
export function AnalyseGames({
  path,
  numbers,
  onClose,
  created,
  openDatabase,
}: {
  path: string;
  /** The games to analyse. Without them only a running analysis shows. */
  numbers: number[] | undefined;
  onClose: () => void;
  created: (path: string) => void;
  openDatabase: (path: string, title: string) => void;
}) {
  const label = useId();
  const [analysis, setAnalysis] = useState<GameAnalysis>();
  const [open, setOpen] = useState(false);
  const [engine, setEngine] = useState<string>();
  const [failure, setFailure] = useState("");
  const [pace, setPace] = useState(1000);
  const [stopping, setStopping] = useState(false);
  const running = !!analysis && !analysis.end;

  const read = useCallback(async () => {
    const answer = await ask({ type: "PollGameAnalysis" });
    return answer.analysis ?? undefined;
  }, []);

  // Another open database can start an analysis at any time. One that has ended is old news.
  useEffect(() => {
    if (running) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    async function look() {
      const latest = await read().catch(() => undefined);
      if (!current) return;
      if (latest && !latest.end) setAnalysis(latest);
      else timer = setTimeout(look, 2000);
    }
    void look();
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [running, read]);

  useEffect(() => {
    if (!running) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const latest = await read();
        if (current && latest) setAnalysis(latest);
      } catch (cause) {
        if (current) setFailure(errorText(cause));
      }
      if (current) timer = setTimeout(poll, 500);
    }
    timer = setTimeout(poll, 150);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [running, read]);

  // A new choice puts the result of an earlier analysis away.
  useEffect(() => {
    if (numbers) setAnalysis((earlier) => (earlier?.end ? undefined : earlier));
  }, [numbers]);

  const choosing = !!numbers && !analysis;
  useEffect(() => {
    if (!choosing) return;
    let current = true;
    setFailure("");
    void ask({ type: "EngineInventory", action: { type: "List" } }).then(
      ({ entries }) => {
        if (current)
          setEngine(entries.find((entry) => entry.is_default)?.name ?? "");
      },
      (cause: unknown) => {
        if (current) setFailure(errorText(cause));
      },
    );
    return () => {
      current = false;
    };
  }, [choosing]);

  function close() {
    setOpen(false);
    if (analysis?.end) setAnalysis(undefined);
    onClose();
  }

  async function start(numbers: number[]) {
    setFailure("");
    try {
      const { path: destination } = await ask({ type: "PickNewDatabasePath" });
      if (!destination) return;
      setStopping(false);
      const answer = ask({
        type: "AnalyseDatabaseGames",
        path,
        numbers,
        destination,
        thinking_time: pace,
      });
      setAnalysis({
        source: path,
        destination,
        games: numbers.length,
        positions: 0,
        done: 0,
        seconds_left: 0,
        finished: [],
        end: null,
      });
      setOpen(true);
      const { analysis: ended } = await answer;
      setAnalysis(ended);
      if (ended.end?.type === "Saved") created(ended.destination);
    } catch (cause) {
      setAnalysis(undefined);
      setFailure(errorText(cause));
    }
  }

  async function stop() {
    setStopping(true);
    try {
      await ask({ type: "StopGameAnalysis" });
    } catch (cause) {
      setStopping(false);
      setFailure(errorText(cause));
    }
  }

  const shown = open || !!numbers;
  if (!shown) {
    if (!analysis) return null;
    return (
      <div className={strip} role="status">
        {running && <LoaderCircle aria-hidden="true" className={spinner} />}
        <span>
          {heading(analysis)}
          {running &&
            analysis.positions > 0 &&
            ` · ${timeLeft(analysis.seconds_left)}`}
        </span>
        <button type="button" className={button} onClick={() => setOpen(true)}>
          Show analysis
        </button>
      </div>
    );
  }
  return (
    <dialog
      data-block-file-drop=""
      className={confirmation}
      aria-labelledby={label}
      ref={(node) => {
        if (node && !node.open) node.showModal();
      }}
      onCancel={(event) => {
        event.preventDefault();
        setFailure("");
        close();
      }}
    >
      <h2 id={label} className={title}>
        {analysis
          ? heading(analysis)
          : `Analyse ${count(numbers?.length ?? 0)}`}
      </h2>
      {analysis ? (
        <AnalysisReport analysis={analysis} />
      ) : (
        <>
          <p>
            {engine === ""
              ? "Add an engine on the page Engines first."
              : `${engine ?? "The engine"} evaluates every position and shows how much each side lost. The analysed games go into a new database, and this one stays as it is.`}
          </p>
          <fieldset className={choices}>
            <legend>Time per position</legend>
            {paces.map(([time, name, detail]) => (
              <label key={time}>
                <input
                  type="radio"
                  name={label}
                  checked={pace === time}
                  onChange={() => setPace(time)}
                />
                {name}
                <span>{detail}</span>
              </label>
            ))}
          </fieldset>
        </>
      )}
      {failure && (
        <p role="alert" className={refusal}>
          {failure}
        </p>
      )}
      <div className={confirmationActions}>
        {running && (
          <button
            type="button"
            className={button}
            disabled={stopping}
            title="Ends the analysis and keeps the finished games"
            onClick={() => void stop()}
          >
            {stopping ? "Stopping…" : "Stop"}
          </button>
        )}
        <button
          type="button"
          className={button}
          onClick={() => {
            setFailure("");
            close();
          }}
        >
          {running ? "Hide" : analysis ? "Close" : "Cancel"}
        </button>
        {analysis?.end?.type === "Saved" && (
          <button
            type="button"
            className={`${button} ${confirmButton}`}
            onClick={(event) => {
              // The frame opens a tab in the background while a dialog is open.
              event.currentTarget.closest("dialog")?.close();
              openDatabase(
                analysis.destination,
                fileName(analysis.destination),
              );
              close();
            }}
          >
            Open database
          </button>
        )}
        {!analysis && numbers && (
          <button
            type="button"
            className={`${button} ${confirmButton}`}
            disabled={!engine}
            onClick={() => void start(numbers)}
          >
            Analyse…
          </button>
        )}
      </div>
    </dialog>
  );
}
