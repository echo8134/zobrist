import {
  createElement,
  type EffectCallback,
  useLayoutEffect,
  useSyncExternalStore,
} from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, test, vi } from "vitest";
import { StartFaceTasks } from "../../component";
import type { EngineOffer } from "../../generated/EngineOffer";
import type { Response } from "../../generated/Response";
import {
  addVariation,
  EngineAnalysis,
  followAnalysis,
  searchMeasurements,
} from "./EngineAnalysis";
import { EnginesPage, EngineTools } from "./EnginesPage";

const ask = vi.hoisted(() => vi.fn());
vi.mock("../../ipc", () => ({ ask }));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useLayoutEffect: vi.fn(),
  useSyncExternalStore: vi.fn(),
}));

type Answer = Extract<Response, { type: "Analysis" }>;

afterEach(() => {
  vi.resetAllMocks();
});

const engine = {
  name: "local-uci",
  path: "/programs/local-uci",
  installed: false,
};

function stoppedTile(entries: (typeof engine)[] | undefined, error = "") {
  vi.mocked(useSyncExternalStore).mockReturnValueOnce({ entries, error });
  return renderToStaticMarkup(
    createElement(EngineAnalysis, {
      game: 7,
      origin: { revision: 10, place: [] },
      draw: vi.fn(),
    }),
  );
}

test("a download leaves analysis available on the board and toolbar", () => {
  const state = {
    entries: [engine],
    pending: { type: "Download", engine: "Lc0", variant: "Dnnl" },
    error: "",
  };
  vi.mocked(useSyncExternalStore).mockReturnValue(state);
  const tile = renderToStaticMarkup(
    createElement(EngineAnalysis, {
      game: 7,
      origin: { revision: 10, place: [] },
      draw: vi.fn(),
    }),
  );
  expect(tile).toContain('aria-label="Start engine">');
  const toolbar = renderToStaticMarkup(
    createElement(EngineTools, { running: false, toggle: vi.fn() }),
  );
  expect(toolbar).toContain('aria-pressed="false">');
});

test("the public catalog shows build choices and only one action for each reviewed project", () => {
  const stockfish: EngineOffer = {
    engine: "Stockfish",
    name: "Stockfish",
    version: "19",
    platform: "Windows x64",
    source:
      "https://github.com/official-stockfish/Stockfish/releases/tag/sf_19",
    builds: [{ variant: "Universal", bytes: 81431614 }],
    installed: null,
  };
  const leela: EngineOffer = {
    engine: "Lc0",
    name: "Leela Chess Zero",
    version: "0.32.1",
    platform: "Windows x64",
    source: "https://github.com/LeelaChessZero/lc0/releases/tag/v0.32.1",
    builds: [
      { variant: "Dnnl", bytes: 24001097 },
      { variant: "Cuda12", bytes: 581970338 },
    ],
    installed: null,
  };
  const render = (offers: EngineOffer[], extra: object = {}) => {
    vi.mocked(useSyncExternalStore).mockReturnValueOnce({
      entries: [],
      offers,
      error: "",
      ...extra,
    });
    return renderToStaticMarkup(createElement(EnginesPage));
  };
  const page = render([stockfish, leela]);
  expect(page).toContain("Public engines");
  expect(page).toContain('aria-label="Install Stockfish"');
  expect(page).toContain('aria-label="Install Leela Chess Zero"');
  expect(page).toContain("81.4 MB");
  expect(page).toContain("CPU · DNNL");
  expect(page).toContain("GPU · CUDA 12");
  expect(page).toContain("Cloud engines");
  expect(page).toContain("Planned");
  const pending = render([stockfish, leela], {
    pending: { type: "Download", engine: "Stockfish", variant: "Universal" },
  });
  expect(pending).toContain("Cancel download");
  expect(pending).not.toContain('aria-label="Install Stockfish"');
  const current = render([
    {
      ...stockfish,
      installed: {
        variant: "Universal",
        path: "/a",
        version: "19",
        update: false,
      },
    },
    { ...leela, builds: [], platform: "Linux x64" },
  ]);
  expect(current).toContain("Installed");
  expect(current).not.toContain('aria-label="Install Stockfish"');
  expect(current).toContain("No package for Linux x64");
  expect(current).not.toContain('aria-label="Install Leela Chess Zero"');
  const update = render([
    {
      ...stockfish,
      installed: {
        variant: "Universal",
        path: "/a",
        version: "18",
        update: true,
      },
    },
    {
      ...leela,
      installed: {
        variant: "Dnnl",
        path: "/b",
        version: "0.32.0",
        update: true,
      },
    },
  ]);
  expect(update).toContain('aria-label="Update Stockfish"');
  expect(update).toContain('aria-label="Update Leela Chess Zero"');
  expect(update).toContain("Update all");
});

test("an empty tile offers both setup actions in place of a failed start", () => {
  const markup = stoppedTile([]);
  expect(markup).toContain("Add engine…");
  expect(markup).toContain("Install engine…");
  expect(markup).not.toContain('role="alert"');
  expect(markup).not.toContain('aria-label="Start engine"');
});

test("the empty engine tile discloses the FEN recipient before lookup", () => {
  const markup = stoppedTile([]);
  expect(markup).toContain("Lichess Cloud");
  expect(markup).toContain("Sends this position (FEN) to Lichess.");
  expect(ask).not.toHaveBeenCalled();
});

test("a failed inventory lookup offers Retry and leaves the selection alone", () => {
  const markup = stoppedTile(undefined, "Cannot read the engine list.");
  expect(markup).toContain("Cannot read the engine list.");
  expect(markup).toContain("Retry");
  expect(markup).not.toContain("Install engine…");
  expect(markup).not.toContain('aria-label="Start engine"');
  vi.mocked(useSyncExternalStore).mockReturnValueOnce({
    entries: undefined,
    error: "Cannot read the engine list.",
  });
  const page = renderToStaticMarkup(createElement(EnginesPage));
  expect(page).toContain("Cannot read the engine list.");
  expect(page).toContain("Retry");
});

test("the stopped tile identifies the selected program and its settings", () => {
  const markup = stoppedTile([engine]);
  expect(markup).toContain("local-uci</h2>");
  expect(markup).toContain('aria-label="Settings for local-uci"');
  expect(markup).toContain('aria-label="Start engine"');
});

test("the selected path stays fixed until Rust has answered Start", async () => {
  const second = { ...engine, path: "/other/local-uci" };
  vi.mocked(useSyncExternalStore).mockImplementation((_, current) =>
    Object.assign({}, current(), { entries: [engine, second] }),
  );
  const page = () => renderToStaticMarkup(createElement(EnginesPage));
  const origin = { revision: 10, place: [] };
  ask.mockResolvedValue({
    type: "Analysis",
    snapshot: { game: 7, ...origin, generation: 1, state: { type: "Stopped" } },
  });
  const search = followAnalysis(7, origin, 2, vi.fn());
  try {
    expect(page()).toContain(
      'disabled="" aria-describedby="engine-1">Make default',
    );
  } finally {
    search.stop();
    await Promise.resolve();
  }
  expect(page()).toContain(
    'type="button" aria-describedby="engine-1">Make default',
  );
});

test("revealing an engine through Compare or Split waits for Start", () => {
  const effects: EffectCallback[] = [];
  vi.mocked(useLayoutEffect).mockImplementation((effect) => {
    effects.push(effect);
  });
  ask.mockReturnValue(new Promise(() => {}));
  vi.mocked(useSyncExternalStore).mockReturnValueOnce({
    entries: [engine],
    error: "",
  });
  const markup = renderToStaticMarkup(
    createElement(
      StartFaceTasks,
      { value: false },
      createElement(EngineAnalysis, {
        game: 7,
        origin: { revision: 10, place: [] },
        draw: vi.fn(),
      }),
    ),
  );
  const cleanups = effects.map((effect) => effect());
  try {
    expect(markup).toContain('aria-label="Start engine"');
    expect(ask).not.toHaveBeenCalled();
  } finally {
    for (const cleanup of cleanups) cleanup?.();
  }
});

test("duplicate and refused variations give feedback without redrawing the game", async () => {
  const row: Answer["snapshot"] = {
    game: 7,
    generation: 2,
    revision: 10,
    place: [0],
    state: { type: "Stopped" },
  };
  const draw = vi.fn();
  ask.mockResolvedValueOnce({ answer: { type: "Present" } });
  expect(await addVariation(row, ["e7e5"], draw)).toBe("Already in notation.");
  ask.mockResolvedValueOnce({ answer: { type: "Refused" } });
  expect(await addVariation(row, ["c7c5"], draw)).toBe(
    "Variation no longer available.",
  );
  expect(draw).not.toHaveBeenCalled();
  expect(ask).toHaveBeenLastCalledWith({
    type: "AddEngineVariation",
    game: 7,
    generation: 2,
    revision: 10,
    place: [0],
    moves: ["c7c5"],
  });
  ask.mockResolvedValueOnce({
    answer: { type: "Added", picture: { revision: 10 } },
  });
  expect(await addVariation(row, ["d7d5"], draw)).toBeUndefined();
  expect(draw).toHaveBeenCalledExactlyOnceWith({ revision: 10 }, row);
});

test("the header shows only measured depth and speed", () => {
  expect(searchMeasurements(30, 7_555_000)).toBe("depth 30 · 7,555 kN/s");
  expect(searchMeasurements(null, 7_555_000)).toBe("7,555 kN/s");
  expect(searchMeasurements(8, null)).toBe("depth 8");
  expect(searchMeasurements(null, null)).toBe("");
  expect(searchMeasurements(null, 345)).toBe("345 N/s");
});

test("a poll from the first visit cannot put its lines on the board after the player returns", async () => {
  vi.useFakeTimers();
  const shown: Answer["snapshot"][] = [];
  let answer = (_response: Answer) => {};
  ask.mockImplementation(
    () =>
      new Promise<Answer>((resolve) => {
        answer = resolve;
      }),
  );
  const search = followAnalysis(7, { revision: 10, place: [] }, 2, (snapshot) =>
    shown.push(snapshot),
  );
  try {
    const start = shown[0];
    if (!start) throw new Error("The board did not start the engine.");
    const { generation } = start;
    function lines(revision: number, evaluation: string): Answer {
      return {
        type: "Analysis",
        snapshot: {
          game: 7,
          revision,
          place: [],
          generation,
          state: {
            type: "Searching",
            name: "Engine A",
            depth: 30,
            nodes_per_second: 7_555_000,
            line_count: 2,
            maximum_lines: 5,
            lines: [
              { evaluation, notation: "1. e4 e5", moves: ["e2e4", "e7e5"] },
            ],
          },
        },
      };
    }

    answer(lines(10, "+0.34"));
    await Promise.resolve();
    await vi.advanceTimersToNextTimerAsync();
    expect(shown.at(-1)).toEqual(lines(10, "+0.34").snapshot);
    expect(ask).toHaveBeenLastCalledWith({
      type: "Analysis",
      game: 7,
      action: "Status",
      line_count: 2,
      generation,
    });

    search.follow({ revision: 11, place: [0] }, 2);
    search.follow({ revision: 12, place: [] }, 2);
    expect(shown.at(-1)?.state).toEqual({
      type: "Searching",
      name: "Engine A",
      depth: null,
      nodes_per_second: null,
      line_count: 2,
      maximum_lines: 5,
      lines: [],
    });
    expect(ask).toHaveBeenCalledTimes(2);
    answer(lines(10, "+9.99"));
    await Promise.resolve();
    expect(shown.at(-1)?.state).toEqual({
      type: "Searching",
      name: "Engine A",
      depth: null,
      nodes_per_second: null,
      line_count: 2,
      maximum_lines: 5,
      lines: [],
    });
    expect(ask).toHaveBeenCalledTimes(3);
    answer(lines(12, "+0.41"));
    await Promise.resolve();
    expect(shown.at(-1)).toEqual(lines(12, "+0.41").snapshot);

    await vi.advanceTimersToNextTimerAsync();
    const last = shown.length;
    const late = answer;
    search.stop();
    expect(ask).toHaveBeenLastCalledWith({
      type: "Analysis",
      game: 7,
      action: "Stop",
      line_count: 2,
      generation,
    });
    late(lines(12, "+8.88"));
    await Promise.resolve();
    expect(shown).toHaveLength(last);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    search.stop();
    vi.useRealTimers();
  }
});
