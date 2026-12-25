import type { AnalysisState } from "../generated/AnalysisState";
import type { BrowserEngine, EngineControls } from "./rust/zobrist_browser";

/** The game on the board and the selected move in it. */
export type EnginePlace = {
  pgn: string;
  place: number[];
  /** Whether to look for what the opponent threatens there. */
  threat?: boolean;
};

export type EnginePicture = Extract<AnalysisState, { type: "Searching" }>;

export type EngineState =
  | { type: "Searching"; picture?: EnginePicture }
  | { type: "Failed"; message: string };

const program = "/assets/stockfish-19-lite-single";
const notStarted = "The engine could not start. Reload the page and try again.";
/** A slow connection needs this long for the engine. */
const loadingTime = 60_000;
/** The engine writes many lines per second, and a player reads none of them that fast. */
const drawingPause = 250;

/** Loads the Rust side and the engine, so that a missing file shows before a worker starts. */
async function load() {
  const rust = await import("./rust/zobrist_browser");
  await rust.default();
  // The worker does not tell when its second file is missing. It then finds this one in the
  // cache of the browser.
  const file = await fetch(`${program}.wasm`);
  if (!file.ok) throw new Error("Missing engine");
  await file.arrayBuffer();
  return rust;
}

/** Asks an engine of its own for the settings it offers, until the session has ended. */
export async function readEngineControls(
  ended: AbortSignal,
): Promise<EngineControls> {
  let worker: Worker | undefined;
  let waiting: ReturnType<typeof setTimeout> | undefined;
  let over = false;
  const givenUp = new Promise<never>((_, reject) => {
    waiting = setTimeout(reject, loadingTime);
    ended.addEventListener("abort", reject, { once: true });
  });
  async function read() {
    const rust = await load();
    // The download can arrive after the player was told that it did not.
    if (over) throw new Error(notStarted);
    const engine = new Worker(`${program}.js`);
    worker = engine;
    const output: string[] = [];
    await new Promise<void>((resolve, reject) => {
      engine.onerror = reject;
      engine.onmessage = ({ data }: MessageEvent<unknown>) => {
        output.push(String(data));
        if (data === "uciok") resolve();
      };
      engine.postMessage("uci");
    });
    return new rust.EngineControls(output);
  }
  try {
    return await Promise.race([read(), givenUp]);
  } catch {
    throw new Error(notStarted);
  } finally {
    over = true;
    clearTimeout(waiting);
    worker?.terminate();
  }
}

/**
 * Runs Stockfish in a worker on the player's device. Rust reads its lines and chooses the
 * commands, so this only carries text between the two. The settings are the text that the
 * `EngineControls` gave the page to keep.
 */
export function runEngine(
  board: EnginePlace,
  lineCount: number,
  show: (state: EngineState) => void,
  settings = "{}",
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
    const last = engine;
    worker = undefined;
    engine = undefined;
    try {
      last?.free();
    } catch {
      // Rust does not let go of an engine that it was using when it crashed.
    }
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
    carry((engine) =>
      show({ type: "Searching", picture: JSON.parse(engine.picture()) }),
    );
  }

  async function start() {
    const rust = await load();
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
        board.threat ?? false,
        lineCount,
        settings,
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
        const { pgn, place, threat = false } = board;
        engine.follow(pgn, Uint32Array.from(place), threat, lineCount);
        show({ type: "Searching", picture: JSON.parse(engine.picture()) });
      });
    },
    stop,
  };
}
