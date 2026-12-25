import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { DesktopRequest } from "../generated/DesktopRequest";
import type { Response as Answer } from "../generated/Response";
import { answer } from "./answers";
import { engineAnswers } from "./engineAnswers";
import { openGames } from "./games";
import program from "./rust/zobrist_browser_bg.wasm?url&inline";

type Rust = typeof import("./rust/zobrist_browser");

// The browser fetches the program from the server. The test gives it the same file.
const file = await (await fetch(program)).arrayBuffer();
vi.mock("./rust/zobrist_browser", async (original) => {
  const rust = await original<Rust>();
  const module = await WebAssembly.compile(file);
  return { ...rust, default: async () => rust.initSync({ module }) };
});

const introduction = [
  "id name Stockfish 19 Lite WASM",
  "option name Threads type spin default 1 min 1 max 1",
  "option name Hash type spin default 16 min 1 max 33554432",
  "option name MultiPV type spin default 1 min 1 max 256",
  "uciok",
];

/** Stands in for Stockfish. It answers the exchange at once, and a test plays its lines. */
class FakeStockfish {
  sent: string[] = [];
  ended = false;
  onmessage?: (event: { data: unknown }) => void;
  constructor() {
    workers.push(this);
  }
  postMessage(command: string) {
    this.sent.push(command);
    if (command === "uci") this.say(...introduction);
    if (command === "isready") this.say("readyok");
    if (command === "stop") this.say("bestmove e2e4");
  }
  say(...lines: string[]) {
    for (const data of lines) queueMicrotask(() => this.onmessage?.({ data }));
  }
  terminate() {
    this.ended = true;
  }
}
const workers: FakeStockfish[] = [];
const storage = new Map<string, string>();

beforeEach(() => {
  workers.length = 0;
  storage.clear();
  vi.stubGlobal("Worker", FakeStockfish);
  vi.stubGlobal("fetch", async () => new Response("engine"));
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    },
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function setUp(pgn = "1. e4 e5 *", place = [0]) {
  const games = await openGames(vi.fn());
  const { game } = games.openCopy({ pgn, place });
  const engine = engineAnswers(games);
  const ask = <Asked extends DesktopRequest>(request: Asked) =>
    answer({ ...games.answers, ...engine.answers }, request) as Promise<
      Extract<Answer, { type: Asked["type"] }>
    >;
  const analysis = async (
    action: "Start" | "Status" | "Stop",
    generation = 1,
    more: { tile?: number; threat?: number; line_count?: number } = {},
  ) => {
    const request = { game, action, generation, line_count: 1, ...more };
    return (await ask({ type: "Analysis", ...request })).snapshot;
  };
  /** Waits until the tile shows this line. */
  const shows = (notation: string, generation = 1) =>
    vi.waitFor(async () => {
      const snapshot = await analysis("Status", generation);
      expect(snapshot.state).toMatchObject({ lines: [{ notation }] });
      return snapshot;
    });
  return { games, game, engine, ask, analysis, shows };
}

/** The worker that searches, once it has its position. */
function searching(index = 0) {
  return vi.waitFor(() => {
    const worker = workers[index];
    if (worker?.sent.at(-1) !== "go infinite") throw new Error("not started");
    return worker;
  });
}

test("a started engine shows its lines for the board, and Stop ends it", async () => {
  const { game, analysis, shows } = await setUp();
  expect(await analysis("Start")).toEqual({
    game,
    place: [0],
    revision: 0,
    generation: 1,
    state: {
      type: "Searching",
      name: "Stockfish 19 lite",
      depth: null,
      nodes: null,
      nodes_per_second: null,
      threads: null,
      hash: null,
      line_count: 1,
      maximum_lines: 5,
      lines: [],
      ending: null,
    },
  });
  const worker = await searching();
  expect(worker.sent.at(-2)).toBe("position startpos moves e2e4");
  worker.say("info depth 12 nodes 5000 nps 900 score cp -30 pv e7e5 g1f3");
  expect((await shows("1... e5 2. Nf3")).state).toMatchObject({
    name: "Stockfish 19 lite",
    depth: 12,
    nodes: 5000,
    threads: 1,
    hash: 16,
    lines: [{ evaluation: "+0.30", moves: ["e7e5", "g1f3"] }],
  });

  expect((await analysis("Stop")).state).toEqual({ type: "Stopped" });
  expect(worker.ended).toBe(true);
  expect((await analysis("Status")).state).toEqual({ type: "Stopped" });
});

test("the search follows the board and drops the lines of the old position", async () => {
  const { game, ask, analysis, shows } = await setUp();
  await analysis("Start");
  const worker = await searching();
  worker.say("info depth 9 score cp 0 pv e7e5");
  await shows("1... e5");
  await ask({ type: "GoTo", game, place: [0, 0] });
  expect(await analysis("Status")).toMatchObject({
    place: [0, 0],
    revision: 1,
    state: { type: "Searching", lines: [] },
  });
  await vi.waitFor(() =>
    expect(worker.sent.slice(-3)).toEqual([
      "stop",
      "position startpos moves e2e4 e7e5",
      "go infinite",
    ]),
  );
  const commands = worker.sent.length;
  await ask({ type: "SetComment", game, text: "Open game" });
  await analysis("Status");
  expect(worker.sent).toHaveLength(commands);
});

test("more lines are asked from the running engine", async () => {
  const { analysis } = await setUp();
  await analysis("Start");
  const worker = await searching();
  const { state } = await analysis("Status", 1, { line_count: 3 });
  expect(state).toMatchObject({ line_count: 3 });
  await vi.waitFor(() =>
    expect(worker.sent).toContain("setoption name MultiPV value 3"),
  );
  expect(workers).toHaveLength(1);
});

test("a start that a later stop has overtaken runs nothing", async () => {
  const { analysis } = await setUp();
  await analysis("Stop", 2);
  expect((await analysis("Start", 1)).state).toEqual({ type: "Stopped" });
  expect((await analysis("Start", 2)).state).toEqual({ type: "Stopped" });
  expect(workers).toEqual([]);
  expect((await analysis("Start", 3)).state.type).toBe("Searching");
});

test("each tile has a search of its own, and the end of the session ends all", async () => {
  const { engine, analysis } = await setUp();
  await analysis("Start", 1);
  await searching(0);
  await analysis("Start", 2, { tile: 2 });
  await searching(1);
  await analysis("Stop", 1);
  expect(workers.map(({ ended }) => ended)).toEqual([true, false]);
  engine.stop();
  expect(workers.map(({ ended }) => ended)).toEqual([true, true]);
});

test("a closed game takes its engine with it", async () => {
  const { game, ask, analysis } = await setUp();
  await analysis("Start");
  const worker = await searching();
  await ask({ type: "CloseGame", game });
  expect(await analysis("Status")).toMatchObject({
    place: [],
    state: { type: "Stopped" },
  });
  expect(worker.ended).toBe(true);
});

test("a line joins the notation once, and only from the position it belongs to", async () => {
  const { game, ask, analysis, shows } = await setUp();
  await analysis("Start");
  (await searching()).say("info depth 9 score cp 0 pv c7c5 g1f3");
  await shows("1... c5 2. Nf3");
  const add = async (change: { generation?: number; moves?: string[] } = {}) =>
    (
      await ask({
        type: "AddEngineVariation",
        game,
        revision: 0,
        generation: 1,
        place: [0],
        moves: ["c7c5", "g1f3"],
        ...change,
      })
    ).answer;
  expect(await add({ generation: 2 })).toEqual({ type: "Refused" });
  expect(await add({ moves: [] })).toEqual({ type: "Refused" });
  expect(await add()).toMatchObject({
    type: "Added",
    picture: { place: [0], canUndo: true },
  });
  expect(await ask({ type: "GamePgn", game })).toMatchObject({
    text: "1. e4 e5 (1... c5 2. Nf3) *\n",
  });
  expect(await add()).toEqual({ type: "Present" });
  await ask({ type: "GoTo", game, place: [] });
  expect(await add()).toEqual({ type: "Refused" });
});

test("a threat belongs to one position and never joins the notation", async () => {
  const { game, ask, analysis, shows } = await setUp("1. e4 e5 *", [0, 0]);
  await analysis("Start", 1, { threat: 0 });
  const worker = await searching();
  expect(worker.sent.at(-2)).toBe(
    "position fen rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 2",
  );
  worker.say("info depth 9 score cp 0 pv d8h4");
  await shows("2... Qh4");
  const row = { game, revision: 0, generation: 1, place: [0, 0] };
  const { answer } = await ask({
    type: "AddEngineVariation",
    ...row,
    moves: ["d8h4"],
  });
  expect(answer).toEqual({ type: "Refused" });
  await ask({ type: "GoTo", game, place: [0] });
  await analysis("Status");
  await vi.waitFor(() =>
    expect(worker.sent.at(-2)).toBe("position startpos moves e2e4"),
  );
});

test("the inventory holds the one engine of the browser", async () => {
  const { ask } = await setUp();
  const list = { type: "EngineInventory", action: { type: "List" } } as const;
  expect(await ask(list)).toEqual({
    type: "EngineInventory",
    entries: [
      {
        name: "Stockfish 19 lite",
        path: "Stockfish 19 lite",
        installed: true,
        is_default: true,
      },
    ],
    offers: [],
  });
  expect(workers).toEqual([]);
});

test("saved settings outlast the session and reach the next start", async () => {
  const path = "Stockfish 19 lite";
  const { ask } = await setUp();
  const change = async (action: "Settings" | "SaveSettings", hash = "64") => {
    const { entries } = await ask({
      type: "EngineInventory",
      action:
        action === "Settings"
          ? { type: action, path }
          : { type: action, path, values: { Hash: hash } },
    });
    return entries[0]?.settings?.find(({ name }) => name === "Hash");
  };
  expect(await change("Settings")).toMatchObject({ value: "16", max: 1024 });
  await expect(change("SaveSettings", "2000")).rejects.toThrow(
    "Invalid setting for Hash.",
  );
  expect(await change("Settings")).toMatchObject({ value: "16" });
  expect(await change("SaveSettings")).toMatchObject({ value: "64" });
  expect(workers).toHaveLength(1);
  expect(workers[0]?.ended).toBe(true);

  const { analysis } = await setUp();
  await analysis("Start");
  expect((await searching(1)).sent).toContain("setoption name Hash value 64");
});

test("settings that another tab of the browser saved count here too", async () => {
  const path = "Stockfish 19 lite";
  const { ask, analysis } = await setUp();
  storage.set("zobrist.engineSettings", '{"Hash":"64"}');
  const { entries } = await ask({
    type: "EngineInventory",
    action: { type: "Settings", path },
  });
  expect(entries[0]?.settings).toContainEqual(
    expect.objectContaining({ name: "Hash", value: "64" }),
  );
  await analysis("Start");
  expect((await searching(1)).sent).toContain("setoption name Hash value 64");
});

test("without storage the saved settings last until the page is closed", async () => {
  vi.stubGlobal("window", {
    get localStorage() {
      throw new Error("Storage is blocked.");
    },
  });
  const path = "Stockfish 19 lite";
  const { ask, analysis } = await setUp();
  await ask({
    type: "EngineInventory",
    action: { type: "SaveSettings", path, values: { Hash: "64" } },
  });
  await analysis("Start");
  expect((await searching(1)).sent).toContain("setoption name Hash value 64");
});

test("the end of the session ends the engine that tells its settings", async () => {
  const { ask, engine } = await setUp();
  vi.spyOn(FakeStockfish.prototype, "postMessage").mockReturnValue();
  const asked = ask({
    type: "EngineInventory",
    action: { type: "Settings", path: "Stockfish 19 lite" },
  });
  const refused = expect(asked).rejects.toThrow("The engine could not start.");
  await vi.waitFor(() => expect(workers).toHaveLength(1));
  engine.stop();
  await refused;
  expect(workers[0]?.ended).toBe(true);
});
