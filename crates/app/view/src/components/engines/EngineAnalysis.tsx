import { Minus, Plus } from "lucide-react";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { BoardPlace, Game } from "../../component";
import { sameBoardPlace } from "../../component";
import { IconButton } from "../../controls/IconButton";
import type { Response } from "../../generated/Response";
import { ask } from "../../ipc";
import styles from "./EngineAnalysis.module.css";

type Snapshot = Extract<Response, { type: "Analysis" }>["snapshot"];
const { panel, lineControls } = styles;

let lastGeneration = 0;
let requestedLines = 2;

export function followAnalysis(
  game: number,
  origin: BoardPlace,
  lineCount: number,
  show: (snapshot: Snapshot) => void,
) {
  const generation = ++lastGeneration;
  let active = true;
  let pending = false;
  let maximumLines = 5;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function stop() {
    if (!active) return;
    active = false;
    clearTimeout(timer);
    void ask({
      type: "Analysis",
      game,
      action: "Stop",
      line_count: lineCount,
      generation,
    }).catch(() => {
      // Closing the board can dispose of the game before this request arrives.
    });
  }

  function waiting() {
    show({
      game,
      generation,
      revision: origin.revision,
      place: origin.place,
      state: {
        type: "Searching",
        line_count: lineCount,
        maximum_lines: maximumLines,
        lines: [],
      },
    });
  }

  async function read(type: "Start" | "Status"): Promise<void> {
    clearTimeout(timer);
    pending = true;
    const askedAt = origin;
    const askedCount = lineCount;
    try {
      const { snapshot } = await ask({
        type: "Analysis",
        game,
        action: type,
        line_count: askedCount,
        generation,
      });
      if (!active) return;
      if (
        snapshot.game === game &&
        snapshot.generation === generation &&
        askedCount === lineCount &&
        sameBoardPlace(snapshot, origin)
      ) {
        if (snapshot.state.type === "Searching") {
          lineCount = snapshot.state.line_count;
          maximumLines = snapshot.state.maximum_lines;
        }
        show(snapshot);
        if (snapshot.state.type !== "Searching") {
          stop();
          return;
        }
      }
    } catch (reason) {
      if (active) {
        const message =
          reason instanceof Error ? reason.message : String(reason);
        show({
          game,
          revision: origin.revision,
          place: origin.place,
          generation,
          state: { type: "Failed", message },
        });
        stop();
      }
      return;
    } finally {
      pending = false;
    }
    if (origin !== askedAt || askedCount !== lineCount) {
      void read("Status");
    } else {
      timer = setTimeout(() => void read("Status"), 250);
    }
  }

  waiting();
  void read("Start");
  return {
    follow(next: BoardPlace, count: number) {
      if (!active || (sameBoardPlace(origin, next) && lineCount === count))
        return;
      origin = next;
      lineCount = count;
      waiting();
      if (!pending) void read("Status");
    },
    stop,
  };
}

export function EngineAnalysis({
  game,
  origin,
  draw,
}: {
  game: number;
  origin: BoardPlace;
  draw: Game["draw"];
}) {
  const search = useRef<ReturnType<typeof followAnalysis> | undefined>(
    undefined,
  );
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [lineCount, setLineCount] = useState(requestedLines);
  const [maximumLines, setMaximumLines] = useState(5);
  const chooseLines = useCallback((count: number) => {
    requestedLines = count;
    setLineCount(count);
  }, []);
  const show = useCallback(
    (next: Snapshot) => {
      if (next.state.type === "Searching") {
        chooseLines(next.state.line_count);
        setMaximumLines(next.state.maximum_lines);
      }
      setSnapshot(next);
    },
    [chooseLines],
  );
  useLayoutEffect(() => {
    if (search.current) search.current.follow(origin, lineCount);
    else search.current = followAnalysis(game, origin, lineCount, show);
  }, [game, origin, lineCount, show]);
  useLayoutEffect(
    () => () => {
      search.current?.stop();
      search.current = undefined;
    },
    [],
  );
  const running = snapshot?.state.type === "Searching";
  const displayed =
    snapshot && sameBoardPlace(snapshot, origin) ? snapshot : undefined;
  const state = displayed?.state;

  async function addVariation(row: Snapshot, moves: string[]) {
    const { game, revision, generation, place } = row;
    const { answer } = await ask({
      type: "AddEngineVariation",
      game,
      revision,
      generation,
      place,
      moves,
    });
    if (answer.type === "Added") {
      draw(answer.picture, row);
    }
  }

  return (
    <section className={panel} aria-label="Engine analysis">
      <header>
        <h2>Engine analysis</h2>
        <div className={lineControls}>
          <IconButton
            name="Fewer lines"
            icon={Minus}
            disabled={lineCount <= 1}
            onClick={() => chooseLines(lineCount - 1)}
          />
          <output aria-label="Engine lines">{lineCount}</output>
          <IconButton
            name="More lines"
            icon={Plus}
            disabled={lineCount >= maximumLines}
            onClick={() => chooseLines(lineCount + 1)}
          />
        </div>
        <button
          type="button"
          onClick={() => {
            if (running) {
              search.current?.stop();
              setSnapshot(undefined);
            } else {
              search.current = followAnalysis(game, origin, lineCount, show);
            }
          }}
        >
          {running ? "Stop engine" : "Start engine"}
        </button>
      </header>
      {state?.type === "Failed" && <p role="alert">{state.message}</p>}
      {displayed &&
        state?.type === "Searching" &&
        (state.lines.length === 0 ? (
          <p>Analysing…</p>
        ) : (
          <ol>
            {state.lines.map((line) => (
              <li key={line.notation}>
                <strong>{line.evaluation}</strong>
                <span>{line.notation}</span>
                <button
                  type="button"
                  onClick={() => void addVariation(displayed, line.moves)}
                >
                  Add variation
                </button>
              </li>
            ))}
          </ol>
        ))}
    </section>
  );
}
