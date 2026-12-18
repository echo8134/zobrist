import {
  CloudDownload,
  Minus,
  Play,
  Plus,
  Settings,
  Square,
} from "lucide-react";
import {
  use,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { BoardPlace, Game } from "../../component";
import {
  PublishAnalysis,
  StartFaceTasks,
  sameBoardPlace,
} from "../../component";
import { IconButton } from "../../controls/IconButton";
import type { CloudAnswer } from "../../generated/CloudAnswer";
import type { EngineEntry } from "../../generated/EngineEntry";
import type { Response } from "../../generated/Response";
import { ask, errorText } from "../../ipc";
import styles from "./EngineAnalysis.module.css";
import {
  EngineSetup,
  holdDefaultForStart,
  readEngines,
  useEngineSettings,
} from "./EnginesPage";

type Snapshot = Extract<Response, { type: "Analysis" }>["snapshot"];
const {
  panel,
  lineControls,
  live,
  setup,
  feedback,
  sources,
  cloud: cloudPanel,
  cloudBar,
} = styles;
const speed = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

export function searchMeasurements(
  depth: number | null,
  nodesPerSecond: number | null,
) {
  const measurements = [];
  if (depth !== null) measurements.push(`depth ${depth}`);
  if (nodesPerSecond !== null) {
    measurements.push(
      nodesPerSecond < 1000
        ? `${nodesPerSecond} N/s`
        : `${speed.format(nodesPerSecond / 1000)} kN/s`,
    );
  }
  return measurements.join(" · ");
}

let lastGeneration = 0;
let requestedLines = 2;

export function followAnalysis(
  game: number,
  origin: BoardPlace,
  askedLines: number,
  show: (snapshot: Snapshot) => void,
  name = "Engine analysis",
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
      line_count: askedLines,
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
        name,
        depth: null,
        nodes_per_second: null,
        line_count: Math.min(askedLines, maximumLines),
        maximum_lines: maximumLines,
        lines: [],
      },
    });
  }

  async function read(type: "Start" | "Status"): Promise<void> {
    clearTimeout(timer);
    pending = true;
    const askedAt = origin;
    const askedCount = askedLines;
    const release = type === "Start" ? holdDefaultForStart() : undefined;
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
        askedCount === askedLines &&
        sameBoardPlace(snapshot, origin)
      ) {
        if (snapshot.state.type === "Searching") {
          maximumLines = snapshot.state.maximum_lines;
          name = snapshot.state.name;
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
      release?.();
    }
    if (origin !== askedAt || askedCount !== askedLines) {
      void read("Status");
    } else {
      timer = setTimeout(() => void read("Status"), 250);
    }
  }

  waiting();
  void read("Start");
  return {
    follow(next: BoardPlace, count: number) {
      if (!active || (sameBoardPlace(origin, next) && askedLines === count))
        return;
      origin = next;
      askedLines = count;
      waiting();
      if (!pending) void read("Status");
    },
    stop,
  };
}

export async function addVariation(
  row: Snapshot | (BoardPlace & { game: number }),
  moves: string[],
  draw: Game["draw"],
) {
  const { game, revision, place } = row;
  const { answer } =
    "generation" in row
      ? await ask({
          type: "AddEngineVariation",
          game,
          revision,
          generation: row.generation,
          place,
          moves,
        })
      : await ask({ type: "AddCloudVariation", game, revision, moves });
  switch (answer.type) {
    case "Added":
      draw(answer.picture, row);
      return;
    case "Present":
      return "Already in notation.";
    case "Refused":
      return "Variation no longer available.";
  }
}

function LichessCloud({
  game,
  origin,
  draw,
  running,
  startLocal,
}: {
  game: number;
  origin: BoardPlace;
  draw: Game["draw"];
  running: boolean;
  startLocal: (() => void) | undefined;
}) {
  const disclosure = useId();
  const section = useRef<HTMLElement>(null);
  const [result, setResult] = useState<CloudAnswer | { type: "Pending" }>();
  const [notice, setNotice] = useState<string>();
  useLayoutEffect(() => {
    const current = section.current;
    const container = current?.parentElement;
    if (container && current) {
      container.scrollTop =
        result && result.type !== "Pending" ? current.offsetTop : 0;
    }
  }, [result]);
  async function lookup() {
    setResult({ type: "Pending" });
    setNotice(undefined);
    try {
      const { answer } = await ask({
        type: "LookupCloud",
        game,
        revision: origin.revision,
      });
      setResult(answer);
    } catch {
      setResult({
        type: "Refused",
        reason: "Lichess Cloud is unavailable. Try again later.",
      });
    }
  }

  return (
    <section
      ref={section}
      className={`${panel} ${cloudPanel}`}
      aria-label="Lichess Cloud"
    >
      {result?.type === "Evaluated" ? (
        <>
          <div className={cloudBar}>
            <b>Lichess Cloud</b>
            <span>Stored · depth {result.depth}</span>
            <button type="button" onClick={() => setResult(undefined)}>
              Hide
            </button>
          </div>
          {notice && (
            <span className={feedback} role="status">
              {notice}
            </span>
          )}
          <ol>
            {result.lines.map((line) => (
              <li key={line.notation}>
                <strong>{line.evaluation}</strong>
                <span>{line.notation}</span>
                <button
                  type="button"
                  onClick={async () => {
                    setNotice(
                      await addVariation(
                        {
                          game,
                          revision: origin.revision,
                          place: origin.place,
                        },
                        line.moves,
                        draw,
                      ).catch(errorText),
                    );
                  }}
                >
                  Add variation
                </button>
              </li>
            ))}
          </ol>
        </>
      ) : (
        <>
          <div className={cloudBar}>
            <button
              type="button"
              disabled={result?.type === "Pending"}
              onClick={lookup}
              aria-describedby={disclosure}
            >
              <CloudDownload aria-hidden="true" />
              Lichess Cloud
            </button>
            <span id={disclosure}>
              {result?.type === "Pending"
                ? "Looking up saved analysis…"
                : "Sends this position (FEN) to Lichess."}
            </span>
          </div>
          {(result?.type === "Missing" || result?.type === "Refused") && (
            <div className={cloudBar} role="status">
              <span>
                {result.type === "Missing"
                  ? "No stored evaluation for this position."
                  : result.reason}
              </span>
              {running ? (
                "Local analysis is running."
              ) : startLocal ? (
                <button type="button" onClick={startLocal}>
                  Start local engine
                </button>
              ) : (
                "Set up a local engine above."
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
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
  const { entries, busy, startBlocked, reading, error, inspect, dialog } =
    useEngineSettings(true);
  const selected = entries?.[0];
  const [program, setProgram] = useState<Pick<EngineEntry, "name" | "path">>();
  const [startWhenOpened, setStartWhenOpened] = useState(use(StartFaceTasks));
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [askedLines, setAskedLines] = useState(requestedLines);
  const [maximumLines, setMaximumLines] = useState(5);
  function chooseLines(count: number) {
    requestedLines = count;
    setAskedLines(count);
  }
  const start = useCallback(() => {
    if (!selected || startBlocked) return;
    // The UCI name need not match the file name. A new default applies only to the next start.
    const { path, name } = selected;
    search.current = followAnalysis(
      game,
      origin,
      askedLines,
      (next) => {
        if (next.state.type === "Searching") {
          setMaximumLines(next.state.maximum_lines);
          setProgram({ path, name: next.state.name });
        }
        setSnapshot(next);
      },
      name,
    );
  }, [game, origin, askedLines, selected, startBlocked]);
  useLayoutEffect(() => {
    if (search.current) search.current.follow(origin, askedLines);
    else if (startWhenOpened && !startBlocked) {
      setStartWhenOpened(false);
      start();
    }
  }, [origin, askedLines, startBlocked, start, startWhenOpened]);
  useLayoutEffect(
    () => () => {
      search.current?.stop();
      search.current = undefined;
    },
    [],
  );
  const displayed =
    snapshot?.game === game && sameBoardPlace(snapshot, origin)
      ? snapshot
      : undefined;
  const state = displayed?.state;
  const searching = state?.type === "Searching" ? state : undefined;
  const publish = use(PublishAnalysis);
  const running = Boolean(searching);
  const shown =
    running || program?.path === selected?.path ? program : selected;
  const toggle = useCallback(() => {
    if (running) {
      search.current?.stop();
      setSnapshot(undefined);
    } else {
      start();
    }
  }, [running, start]);
  useLayoutEffect(() => {
    if (!running && !selected) return;
    publish?.({ running, toggle });
    return () => publish?.(undefined);
  }, [publish, running, selected, toggle]);
  const measurements =
    searching &&
    searchMeasurements(searching.depth, searching.nodes_per_second);
  const shownLines =
    searching?.line_count ?? Math.min(askedLines, maximumLines);

  const [notice, setNotice] = useState<{
    row: Snapshot;
    notation: string;
    message: string;
  }>();
  const lastClick = useRef(0);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(undefined), 3000);
    return () => clearTimeout(timer);
  }, [notice]);
  const besideLine =
    notice &&
    displayed &&
    notice.row.generation === displayed.generation &&
    sameBoardPlace(notice.row, displayed) &&
    searching?.lines.some((line) => line.notation === notice.notation);
  const message = notice && notice.row.game === game && (
    <span className={feedback} role="status">
      {notice.message}
    </span>
  );

  const cloud = (
    <LichessCloud
      key={`${game}/${origin.revision}`}
      game={game}
      origin={origin}
      draw={draw}
      running={running}
      startLocal={selected && !startBlocked ? start : undefined}
    />
  );
  if (!shown) {
    return (
      <div className={sources}>
        <section className={panel} aria-label="Engine analysis">
          <header>
            <h2>{entries ? "Set up an engine" : "Engine analysis"}</h2>
          </header>
          <div className={setup}>
            {error && <p role="alert">{error}</p>}
            {entries ? (
              <EngineSetup busy={busy} />
            ) : busy ? (
              "Loading engines…"
            ) : (
              <button
                type="button"
                className="actionButton"
                onClick={readEngines}
              >
                Retry
              </button>
            )}
          </div>
        </section>
        {cloud}
      </div>
    );
  }

  const tile = (
    <section className={panel} aria-label="Engine analysis">
      <header>
        <h2 title={`${shown.name} · ${shown.path}`}>
          {searching && (
            <span className={live} aria-label="Analysing" role="img" />
          )}
          {shown.name}
        </h2>
        {measurements && <small>{measurements}</small>}
        <div className={lineControls}>
          <IconButton
            name={`Settings for ${shown.name}`}
            icon={Settings}
            disabled={busy && reading !== shown.path}
            onClick={() => inspect(shown.path, shown.name)}
          />
          <IconButton
            name="Fewer lines"
            icon={Minus}
            disabled={shownLines <= 1}
            onClick={() => chooseLines(shownLines - 1)}
          />
          <output aria-label="Engine lines">{shownLines}</output>
          <IconButton
            name="More lines"
            icon={Plus}
            disabled={shownLines >= maximumLines}
            onClick={() => chooseLines(shownLines + 1)}
          />
        </div>
        <button
          type="button"
          aria-label={searching ? "Stop engine" : "Start engine"}
          disabled={!searching && startBlocked}
          onClick={toggle}
        >
          {searching ? (
            <Square aria-hidden="true" />
          ) : (
            <Play aria-hidden="true" />
          )}
          {searching ? "Stop" : "Start"}
        </button>
      </header>
      {!besideLine && message}
      {state?.type === "Failed" && <p role="alert">{state.message}</p>}
      {!searching && state?.type !== "Failed" && (
        <p>Start the engine to analyse this position.</p>
      )}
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
                  onClick={async () => {
                    const click = ++lastClick.current;
                    setNotice(undefined);
                    const message = await addVariation(
                      displayed,
                      line.moves,
                      draw,
                    ).catch(errorText);
                    if (message && click === lastClick.current) {
                      setNotice({
                        row: displayed,
                        notation: line.notation,
                        message,
                      });
                    }
                  }}
                >
                  Add variation
                </button>
                {besideLine && notice.notation === line.notation && message}
              </li>
            ))}
          </ol>
        ))}
    </section>
  );
  return (
    <>
      <div className={sources}>
        {tile}
        {cloud}
      </div>
      {dialog}
    </>
  );
}
