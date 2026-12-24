import { Minus, Play, Plus, Square } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import styles from "../controls/EngineAnalysis.module.css";
import { IconButton } from "../controls/IconButton";
import { searchMeasurements } from "../controls/searchMeasurements";
import { type EnginePlace, type EngineState, runEngine } from "./engine";

const { panel, lineControls, live } = styles;

/** Stockfish on the player's own device, for the position on the board. */
export function EnginePanel({ pgn, place }: EnginePlace) {
  const engine = useRef<ReturnType<typeof runEngine>>(undefined);
  const [state, setState] = useState<EngineState>();
  const [askedLines, setAskedLines] = useState(2);
  // Every answer of the server brings a new array for the same place.
  const step = place.join();
  const [followed, setFollowed] = useState({ pgn, step, askedLines });
  const moved = followed.pgn !== pgn || followed.step !== step;
  if (moved || followed.askedLines !== askedLines)
    setFollowed({ pgn, step, askedLines });
  const board = useRef<EnginePlace>({ pgn, place });
  useLayoutEffect(() => {
    board.current = {
      pgn: followed.pgn,
      place: followed.step ? followed.step.split(",").map(Number) : [],
    };
    engine.current?.follow(board.current, followed.askedLines);
  }, [followed]);
  useLayoutEffect(() => () => engine.current?.stop(), []);
  const running = state?.type === "Searching";
  const picture = running && !moved ? state.picture : undefined;
  const lines = picture?.lines ?? [];
  const measurements =
    picture &&
    searchMeasurements(picture.depth ?? null, picture.nodesPerSecond ?? null);
  const lineCount = picture?.lineCount ?? askedLines;
  const maximumLines = picture?.maximumLines ?? 5;
  return (
    <section className={panel} aria-label="Engine analysis">
      <header>
        <h2>
          {running && (
            <span className={live} aria-label="Analysing" role="img" />
          )}
          Stockfish 19 lite
        </h2>
        {measurements && <small>{measurements}</small>}
        <div className={lineControls}>
          <IconButton
            name="Fewer lines"
            icon={Minus}
            disabled={lineCount <= 1}
            onClick={() => setAskedLines(lineCount - 1)}
          />
          <output aria-label="Engine lines">{lineCount}</output>
          <IconButton
            name="More lines"
            icon={Plus}
            disabled={lineCount >= maximumLines}
            onClick={() => setAskedLines(lineCount + 1)}
          />
        </div>
        <button
          type="button"
          aria-label={running ? "Stop engine" : "Start engine"}
          onClick={() => {
            if (running) {
              engine.current?.stop();
              engine.current = undefined;
              setState(undefined);
            } else {
              engine.current = runEngine(board.current, askedLines, setState);
            }
          }}
        >
          {running ? (
            <Square aria-hidden="true" />
          ) : (
            <Play aria-hidden="true" />
          )}
          {running ? "Stop" : "Start"}
        </button>
      </header>
      {state?.type === "Failed" && <p role="alert">{state.message}</p>}
      {!state && (
        <p>
          Runs on your device. Its{" "}
          <a
            href="/assets/stockfish-license.txt"
            target="_blank"
            rel="noopener noreferrer"
          >
            license and source
          </a>{" "}
          are open.
        </p>
      )}
      {running && lines.length === 0 && <p>Analysing…</p>}
      {lines.length > 0 && (
        <ol>
          {lines.map(({ evaluation, notation }) => (
            <li key={notation}>
              <strong>{evaluation}</strong>
              <span>{notation}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
