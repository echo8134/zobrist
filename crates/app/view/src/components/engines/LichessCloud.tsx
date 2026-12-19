import { Cloud, CloudDownload, Minus, Plus } from "lucide-react";
import { use, useId, useLayoutEffect, useRef, useState } from "react";
import {
  type BoardPlace,
  FaceIdentity,
  PublishAnalysis,
} from "../../component";
import { IconButton } from "../../controls/IconButton";
import type { CloudAnswer } from "../../generated/CloudAnswer";
import { ask, errorText } from "../../ipc";
import styles from "./EngineAnalysis.module.css";

const { panel, cloud, cloudBar, lineControls, feedback } = styles;

// All boards share Rust's non-queuing, two-second guard. Wait from completion
// because the view cannot see when the blocking HTTP request actually began.
let available = Promise.resolve();
let nextLookup = 0;
export function lookupPosition(
  game: number,
  revision: number,
  automatic: boolean,
  show: (answer: CloudAnswer) => void,
) {
  const controller = new AbortController();
  const { signal } = controller;
  const timer = setTimeout(
    () => {
      available = available.then(async () => {
        if (signal.aborted) return;
        const delay = nextLookup - performance.now();
        if (delay > 0)
          await new Promise<void>((resolve) => {
            const waiting = setTimeout(resolve, delay);
            signal.addEventListener(
              "abort",
              () => {
                clearTimeout(waiting);
                resolve();
              },
              { once: true },
            );
          });
        if (signal.aborted) return;
        let result: CloudAnswer;
        try {
          const { answer } = await ask({ type: "LookupCloud", game, revision });
          result = answer;
        } catch {
          result = {
            type: "Refused",
            reason: "Lichess Cloud is unavailable. Try again later.",
          };
        }
        nextLookup = performance.now() + 2050;
        if (!signal.aborted) show(result);
      });
    },
    automatic ? 400 : 0,
  );
  return () => {
    clearTimeout(timer);
    controller.abort();
  };
}

type Props = {
  game: number;
  origin: BoardPlace;
  preferred: boolean;
  running: boolean;
  startLocal: (() => void) | undefined;
  add: (moves: string[]) => Promise<string | undefined>;
};

export function LichessCloud(props: Props) {
  const { preferred, running } = props;
  const [automatic, setAutomatic] = useState(false);
  const [explain, setExplain] = useState(preferred);
  const [lines, setLines] = useState<number>();
  const section = useRef<HTMLElement>(null);
  const identity = use(FaceIdentity);
  const publish = use(PublishAnalysis);
  useLayoutEffect(() => {
    if (!preferred || running) return;
    publish?.(identity, {
      running: automatic,
      current: automatic,
      stop: () => setAutomatic(false),
      start: () => {
        setExplain(true);
        section.current?.querySelector("button")?.focus();
        section.current?.scrollIntoView({ block: "nearest" });
      },
    });
    return () => publish?.(identity, undefined);
  }, [identity, preferred, running, publish, automatic]);

  const permission = useId();
  return (
    <section
      ref={section}
      className={`${panel} ${cloud}`}
      aria-label="Lichess Cloud"
    >
      {automatic ? (
        <div className={cloudBar}>
          <b>
            <Cloud aria-hidden="true" /> Lichess Cloud
          </b>
          <button type="button" onClick={() => setAutomatic(false)}>
            Stop auto updates
          </button>
        </div>
      ) : explain ? (
        <div className={cloudBar}>
          <span id={permission}>
            Automatically send this position and each new position (FEN) on this
            board to Lichess until stopped or closed?
          </span>
          <button
            type="button"
            aria-describedby={permission}
            onClick={() => setAutomatic(true)}
          >
            Allow auto updates
          </button>
          <button type="button" onClick={() => setExplain(false)}>
            Manual only
          </button>
        </div>
      ) : null}
      <CloudPosition
        key={`${props.origin.revision}/${automatic}`}
        {...props}
        automatic={automatic}
        count={lines ?? (automatic ? 2 : 5)}
        choose={setLines}
        explain={explain ? undefined : () => setExplain(true)}
      />
    </section>
  );
}

function CloudPosition({
  game,
  origin: { revision },
  running,
  startLocal,
  add,
  automatic,
  count,
  choose,
  explain,
}: Props & {
  automatic: boolean;
  count: number;
  choose: (count: number) => void;
  explain: (() => void) | undefined;
}) {
  const disclosure = useId();
  const [result, setResult] = useState<
    CloudAnswer | { type: "Pending" } | undefined
  >(automatic ? { type: "Pending" } : undefined);
  const [notice, setNotice] = useState<string>();
  const pending = result?.type === "Pending";
  const bar = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const section = bar.current?.parentElement;
    const container = section?.parentElement;
    if (section && container) {
      container.scrollTop = result && !pending ? section.offsetTop : 0;
    }
  }, [result, pending]);
  useLayoutEffect(() => {
    return pending
      ? lookupPosition(game, revision, automatic, setResult)
      : undefined;
  }, [game, revision, automatic, pending]);

  return (
    <>
      {!automatic && result?.type !== "Evaluated" && (
        <div ref={bar} className={cloudBar}>
          <button
            type="button"
            disabled={pending}
            onClick={() => setResult({ type: "Pending" })}
            aria-describedby={disclosure}
          >
            <CloudDownload aria-hidden="true" />
            Lichess Cloud
          </button>
          <span id={disclosure}>
            {pending
              ? "Looking up saved analysis…"
              : "Sends this position (FEN) to Lichess."}
          </span>
          {explain && (
            <button type="button" onClick={explain}>
              Auto…
            </button>
          )}
        </div>
      )}
      {automatic && pending && (
        <div className={cloudBar} role="status">
          Looking up saved analysis…
        </div>
      )}
      {result?.type === "Evaluated" && (
        <>
          <div ref={automatic ? undefined : bar} className={cloudBar}>
            {!automatic && <b>Lichess Cloud</b>}
            <span>Stored · depth {result.depth}</span>
            <div className={lineControls}>
              <IconButton
                name="Fewer cloud lines"
                icon={Minus}
                disabled={count <= 1}
                onClick={() => choose(count - 1)}
              />
              <output aria-label="Cloud lines">{count}</output>
              <IconButton
                name="More cloud lines"
                icon={Plus}
                disabled={count >= 5}
                onClick={() => choose(count + 1)}
              />
            </div>
            {!automatic && (
              <button
                type="button"
                onClick={() => {
                  setResult(undefined);
                  setNotice(undefined);
                }}
              >
                Hide
              </button>
            )}
          </div>
          {notice && (
            <span className={feedback} role="status">
              {notice}
            </span>
          )}
          <ol>
            {result.lines.slice(0, count).map((line) => (
              <li key={line.notation}>
                <strong>{line.evaluation}</strong>
                <span>{line.notation}</span>
                <button
                  type="button"
                  onClick={async () =>
                    setNotice(await add(line.moves).catch(errorText))
                  }
                >
                  Add variation
                </button>
              </li>
            ))}
          </ol>
        </>
      )}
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
            "Set up a local engine on Engines."
          )}
        </div>
      )}
    </>
  );
}
