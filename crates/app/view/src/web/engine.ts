import type { BrowserEngine, EnginePicture } from "./rust/zobrist_browser";

/** The game on the board and the selected move in it. */
export type EnginePlace = { pgn: string; place: number[] };

export type EngineState =
  | { type: "Searching"; picture?: EnginePicture }
  | { type: "Failed"; message: string };

const program = "/assets/stockfish-19-lite-single";
const notStarted = "The engine could not start. Reload the page and try again.";
/** A slow connection needs this long for the engine. */
const loadingTime = 60_000;
/** The engine writes many lines per second, and a player reads none of them that fast. */
const drawingPause = 250;

/**
 * Runs Stockfish in a worker on the player's device. Rust reads its lines and chooses the
 * commands, so this only carries text between the two.
 */
export function runEngine(
  board: EnginePlace,
  lineCount: number,
  show: (state: EngineState) => void,
) {
  let active = true;
  let engine: BrowserEngine | undefined;
  let worker: Worker | undefined;
  let drawing: ReturnType<typeof setTimeout> | undefined;
  const loading = setTimeout(() => {
    if (!engine?.identified()) fail(notStarted);
  }, loadingTime);

  function stop() {
    active = false;
    clearTimeout(loading);
    clearTimeout(drawing);
    worker?.terminate();
    engine?.free();
    worker = undefined;
    engine = undefined;
  }

  function fail(message: string) {
    if (!active) return;
    stop();
    show({ type: "Failed", message });
  }

  /** Lets Rust act, then sends what it wants to say. Rust refuses with a text for the player. */
  function carry(act: (engine: BrowserEngine) => void) {
    if (!engine) return;
    try {
      act(engine);
      for (const command of engine.takeCommands()) worker?.postMessage(command);
    } catch (reason) {
      fail(typeof reason === "string" ? reason : "The engine stopped.");
    }
  }

  function draw() {
    drawing = undefined;
    carry((engine) => show({ type: "Searching", picture: engine.picture() }));
  }

  async function start() {
    const rust = await import("./rust/zobrist_browser");
    await rust.default();
    // The worker does not tell when its second file is missing. It then finds this one in the
    // cache of the browser.
    const file = await fetch(`${program}.wasm`);
    if (!file.ok) throw new Error("Missing engine");
    await file.arrayBuffer();
    if (!active) return;
    worker = new Worker(`${program}.js`);
    worker.onerror = () => fail(notStarted);
    worker.onmessage = ({ data }: MessageEvent<unknown>) => {
      carry((engine) => engine.receive(String(data)));
      drawing ??= active ? setTimeout(draw, drawingPause) : undefined;
    };
    try {
      engine = new rust.BrowserEngine(
        board.pgn,
        Uint32Array.from(board.place),
        lineCount,
      );
    } catch (reason) {
      fail(typeof reason === "string" ? reason : notStarted);
    }
    carry(() => {});
  }

  show({ type: "Searching" });
  start().catch(() => fail(notStarted));
  return {
    follow(next: EnginePlace, count: number) {
      board = next;
      lineCount = count;
      carry((engine) => {
        engine.follow(board.pgn, Uint32Array.from(board.place), lineCount);
        show({ type: "Searching", picture: engine.picture() });
      });
    },
    stop,
  };
}
