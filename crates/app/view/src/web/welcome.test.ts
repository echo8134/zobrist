import { afterEach, expect, test, vi } from "vitest";
import { answer } from "./answers";
import type { Client, Library } from "./api";
import { openGames } from "./games";
import program from "./rust/zobrist_browser_bg.wasm?url&inline";
import { samplePgn } from "./tourSteps";
import { welcomeAnswers, withoutSample } from "./welcome";

type Rust = typeof import("./rust/zobrist_browser");

// The browser fetches the program from the server. The test gives it the same file.
vi.mock("./rust/zobrist_browser", async (original) => {
  const rust = await original<Rust>();
  const file = await fetch(program);
  const module = await WebAssembly.compile(await file.arrayBuffer());
  return { ...rust, default: async () => rust.initSync({ module }) };
});

afterEach(() => vi.unstubAllGlobals());

const revision = { id: "0123456789abcdef0123456789abcdef", version: 1 };
const nothing: Library = { items: [] };

/** A visit in a browser that already holds these values. */
function visit(
  analyses: () => Promise<Library>,
  stored = new Map(),
  broughtGame = false,
) {
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
    },
  });
  const answers = welcomeAnswers(
    { analyses } as Partial<Client> as Client,
    broughtGame,
  );
  return {
    stored,
    isNew: async () => (await answer(answers, { type: "IsNewPlayer" })).new,
    end: () => answer(answers, { type: "EndWelcome" }),
  };
}

test("a player without a saved game is welcomed until the welcome has ended", async () => {
  const first = visit(async () => nothing);
  expect(await first.isNew()).toBe(true);
  // The page was left in the middle.
  const second = visit(async () => nothing, first.stored);
  expect(await second.isNew()).toBe(true);
  await second.end();
  expect(await visit(async () => nothing, second.stored).isNew()).toBe(false);
});

test("a player who comes with a game from a link is welcomed at the next visit", async () => {
  const first = visit(async () => nothing, new Map(), true);
  expect(await first.isNew()).toBe(false);
  expect(await visit(async () => nothing, first.stored).isNew()).toBe(true);
});

test("a player who has saved games is not new, also in another browser", async () => {
  const saved = { items: [{ ...revision, title: "Petrov" }] };
  expect(await visit(async () => saved).isNew()).toBe(false);
  const damaged = { items: [], damaged: [revision] };
  expect(await visit(async () => damaged).isNew()).toBe(false);
});

test("no welcome when the server or the storage gives no answer", async () => {
  const offline = visit(() => Promise.reject(new Error("Offline.")));
  expect(await offline.isNew()).toBe(false);
  const closed = visit(async () => nothing);
  vi.stubGlobal("window", {
    get localStorage() {
      throw new Error("No storage.");
    },
  });
  expect(await closed.isNew()).toBe(false);
});

test("the page keeps every open game but the sample of the tour", async () => {
  const { games, kept } = withoutSample(await openGames(vi.fn()));
  const paste = (text: string) =>
    answer(games.answers, { type: "OpenPgnText", text });
  const own = (await paste("1. e4 *")).opened;
  const sample = (await paste(samplePgn)).opened;
  expect(sample?.picture.notation).toHaveLength(33);
  expect(games.numbers()).toEqual([own?.game, sample?.game]);
  expect(kept.numbers()).toEqual([own?.game]);
});
