import { Cloud, Minus, Play, Plus, Settings, Square } from "lucide-react";
import {
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { BoardPlace, Game } from "../../component";
import {
  AnalysisTile,
  BoardIdentity,
  FaceIdentity,
  PublishAnalysis,
  StartFaceTasks,
  sameBoardPlace,
} from "../../component";
import { IconButton } from "../../controls/IconButton";
import type { AnalysisLine } from "../../generated/AnalysisLine";
import type { EngineEntry } from "../../generated/EngineEntry";
import type { Response } from "../../generated/Response";
import { ask, errorText } from "../../ipc";
import styles from "./EngineAnalysis.module.css";
import {
  cloudDisclosure,
  EngineSetup,
  engineLabel,
  holdDefaultForStart,
  readEngines,
  useCloudDefault,
  useEngineSettings,
} from "./EnginesPage";
import { useLichessCloud } from "./LichessCloud";

type Snapshot = Extract<Response, { type: "Analysis" }>["snapshot"];
type VariationSource = Snapshot | (BoardPlace & { game: number });
type Run = "Starting local" | "Local" | "Lichess";
const tilesWithLichessLine = new WeakMap<object, Set<number>>();
const { panel, lineControls, live, setup, feedback, stored } = styles;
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
  tile = 1,
) {
  const generation = ++lastGeneration;
  const target = tile === 1 ? {} : { tile };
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
      ...target,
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
        ...target,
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
  row: VariationSource,
  moves: string[],
  draw: Game["draw"],
  tile = 1,
) {
  const { game, revision, place } = row;
  const { answer } =
    "generation" in row
      ? await ask({
          type: "AddEngineVariation",
          game,
          revision,
          generation: row.generation,
          ...(tile === 1 ? {} : { tile }),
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

export function EngineAnalysis({
  game,
  origin,
  draw,
}: {
  game: number;
  origin: BoardPlace;
  draw: Game["draw"];
}) {
  const number = use(AnalysisTile);
  const board = use(BoardIdentity);
  const identity = use(FaceIdentity);
  const search = useRef<ReturnType<typeof followAnalysis> | undefined>(
    undefined,
  );
  const {
    state: inventory,
    entries,
    localDefault: selected,
    busy,
    startBlocked,
    reading,
    error,
    inspect,
    dialog,
  } = useEngineSettings(true);
  const [program, setProgram] =
    useState<Pick<EngineEntry, "name" | "path" | "test">>();
  const preferred = useCloudDefault();
  const opening = use(StartFaceTasks);
  const [run, setRun] = useState<Run | undefined>(
    opening ? (preferred ? "Lichess" : "Starting local") : undefined,
  );
  const [lichessLines, setLichessLines] = useState(2);
  const lichess = run === "Lichess" || (!run && preferred);
  const [showLine, setShowLine] = useState(
    () => tilesWithLichessLine.get(board)?.has(number) ?? false,
  );
  function toggleLine() {
    const tiles = tilesWithLichessLine.get(board) ?? new Set<number>();
    if (showLine) tiles.delete(number);
    else tiles.add(number);
    tilesWithLichessLine.set(board, tiles);
    setShowLine(!showLine);
  }
  const extra = run === "Local" && showLine;
  const cloud = useLichessCloud(
    game,
    origin.revision,
    run === "Lichess" || extra,
  );
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [askedLines, setAskedLines] = useState(requestedLines);
  const [maximumLines, setMaximumLines] = useState(5);
  function chooseLines(count: number) {
    if (lichess) return setLichessLines(count);
    requestedLines = count;
    setAskedLines(count);
  }
  const start = useCallback(() => {
    setRun(preferred ? "Lichess" : "Starting local");
  }, [preferred]);
  useLayoutEffect(() => {
    if (search.current) {
      search.current.follow(origin, askedLines);
      return;
    }
    if (run !== "Starting local" || startBlocked) return;
    if (!selected) {
      setRun(undefined);
      return;
    }
    setRun("Local");
    // The UCI name need not match the file name. A new default applies only to the next start.
    const { path, name } = selected;
    search.current = followAnalysis(
      game,
      origin,
      askedLines,
      (next) => {
        if (next.state.type === "Searching") {
          setMaximumLines(next.state.maximum_lines);
          setProgram(
            next.state.name === name
              ? selected
              : { path, name: next.state.name },
          );
        } else {
          search.current = undefined;
          setRun(undefined);
        }
        setSnapshot(next);
      },
      name,
      number,
    );
  }, [game, origin, askedLines, selected, startBlocked, number, run]);
  useLayoutEffect(
    () => () => {
      search.current?.stop();
      search.current = undefined;
    },
    [],
  );
  const displayed =
    !lichess && snapshot?.game === game && sameBoardPlace(snapshot, origin)
      ? snapshot
      : undefined;
  const state = displayed?.state;
  const searching = state?.type === "Searching" ? state : undefined;
  const publish = use(PublishAnalysis);
  const running = run !== undefined && run !== "Starting local";
  const shown =
    running || program?.path === selected?.path ? program : selected;
  function stop() {
    search.current?.stop();
    search.current = undefined;
    setRun(undefined);
    setSnapshot(undefined);
    setNotice(undefined);
  }
  useLayoutEffect(() => {
    publish?.(identity, {
      running: run !== undefined,
      current: preferred
        ? run === "Lichess"
        : run === "Starting local" ||
          (running && !lichess && program?.path === selected?.path),
      start: preferred || selected || startBlocked ? start : undefined,
    });
    return () => publish?.(identity, undefined);
  }, [
    identity,
    preferred,
    publish,
    run,
    running,
    lichess,
    start,
    program?.path,
    selected,
    startBlocked,
  ]);
  const measurements =
    lichess && cloud?.type === "Evaluated"
      ? `Stored · depth ${cloud.depth}`
      : searching &&
        searchMeasurements(searching.depth, searching.nodes_per_second);
  const shownLines = lichess
    ? lichessLines
    : (searching?.line_count ?? Math.min(askedLines, maximumLines));

  const [notice, setNotice] = useState<{
    row: VariationSource;
    notation: string;
    message: string;
  }>();
  const lastClick = useRef(0);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(undefined), 3000);
    return () => clearTimeout(timer);
  }, [notice]);
  const localLines = searching?.lines ?? [];
  const cloudLines =
    cloud?.type === "Evaluated"
      ? cloud.lines.slice(0, extra ? 1 : lichessLines)
      : [];
  const localNotice = notice && "generation" in notice.row;
  const besideLine =
    notice &&
    sameBoardPlace(notice.row, origin) &&
    ("generation" in notice.row
      ? notice.row.generation === displayed?.generation &&
        localLines.some((line) => line.notation === notice.notation)
      : cloudLines.some((line) => line.notation === notice.notation));
  const message = notice && notice.row.game === game && (
    <span className={feedback} role="status">
      {notice.message}
    </span>
  );

  function variation(line: AnalysisLine, row: VariationSource) {
    const local = "generation" in row;
    return (
      <li
        key={`${local}/${line.notation}`}
        aria-label={!local && extra ? "Lichess line" : undefined}
      >
        <strong>{line.evaluation}</strong>
        <span>
          {!local && extra && cloud?.type === "Evaluated" && (
            <>
              <small className={stored}>
                <Cloud aria-hidden="true" /> Lichess · depth {cloud.depth}
              </small>{" "}
            </>
          )}
          {line.notation}
        </span>
        <button
          type="button"
          onClick={async () => {
            const click = ++lastClick.current;
            setNotice(undefined);
            const message = await addVariation(
              row,
              line.moves,
              draw,
              number,
            ).catch(errorText);
            if (message && click === lastClick.current)
              setNotice({ row, notation: line.notation, message });
          }}
        >
          Add variation
        </button>
        {besideLine &&
          local === localNotice &&
          notice.notation === line.notation &&
          message}
      </li>
    );
  }
  const label = lichess
    ? "Lichess Engine"
    : shown && engineLabel(shown, inventory.offers);
  const tile =
    !lichess && !shown ? (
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
    ) : (
      <section
        className={panel}
        aria-label={lichess ? "Lichess Engine" : "Engine analysis"}
      >
        <header>
          <h2 title={lichess ? cloudDisclosure : `${label} · ${shown?.path}`}>
            {running && (
              <span className={live} aria-label="Analysing" role="img" />
            )}
            {label}
          </h2>
          {measurements && <small>{measurements}</small>}
          <div className={lineControls}>
            {!lichess && (
              <IconButton
                name="Show Lichess line"
                icon={Cloud}
                pressed={showLine}
                title={
                  showLine
                    ? "Turn off the Lichess line for this board"
                    : "Show Lichess line. Automatically sends each position (FEN) to Lichess while this engine runs. Stays on for this board."
                }
                onClick={toggleLine}
              />
            )}
            {!lichess && shown && (
              <IconButton
                name={`Settings for ${label}`}
                icon={Settings}
                disabled={busy && reading !== shown.path}
                onClick={() => inspect(shown.path, label)}
              />
            )}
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
              disabled={shownLines >= (lichess ? 5 : maximumLines)}
              onClick={() => chooseLines(shownLines + 1)}
            />
          </div>
          <button
            type="button"
            aria-label={running ? "Stop engine" : "Start engine"}
            title={lichess && !running ? cloudDisclosure : undefined}
            disabled={!running && !lichess && startBlocked}
            onClick={running ? stop : start}
          >
            {running ? (
              <Square aria-hidden="true" />
            ) : (
              <Play aria-hidden="true" />
            )}
            {running ? "Stop" : "Start"}
          </button>
        </header>
        {!besideLine && message}
        {state?.type === "Failed" && <p role="alert">{state.message}</p>}
        {!running && state?.type !== "Failed" && (
          <p>
            {lichess
              ? cloudDisclosure
              : "Start the engine to analyse this position."}
          </p>
        )}
        {searching && localLines.length === 0 && <p>Analysing…</p>}
        {run === "Lichess" && !cloud && (
          <p role="status">Looking up saved analysis…</p>
        )}
        {run === "Lichess" && cloud?.type === "Missing" && (
          <p role="status">No stored evaluation for this position.</p>
        )}
        {cloud?.type === "Refused" && <p role="alert">{cloud.reason}</p>}
        {(localLines.length > 0 || cloudLines.length > 0) && (
          <ol>
            {displayed && localLines.map((line) => variation(line, displayed))}
            {cloudLines.map((line) =>
              variation(line, {
                game,
                revision: origin.revision,
                place: origin.place,
              }),
            )}
          </ol>
        )}
      </section>
    );
  return (
    <>
      {tile}
      {dialog}
    </>
  );
}
