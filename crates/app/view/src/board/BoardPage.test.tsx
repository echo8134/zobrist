import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ask } from "../ipc";
import { BoardMenus } from "./BoardMenus";
import { BoardPage } from "./BoardPage";
import type { Tab } from "./tabs";

vi.mock("./BoardSettings", () => ({}));
vi.mock("../ipc", async (original) => ({
  ...(await original<typeof import("../ipc")>()),
  ask: vi.fn(),
}));
vi.mock("./BoardMenus", async (original) => {
  const view = await original<typeof import("./BoardMenus")>();
  return { ...view, BoardMenus: vi.fn(view.BoardMenus) };
});

// Keep the result of a menu action for the next static render.
const state: unknown[] = [];
let nextState = 0;
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState(initial: unknown) {
    const index = nextState++;
    if (index === state.length) state.push(initial);
    return [
      state[index],
      (value: unknown) => {
        state[index] = value;
      },
    ];
  },
}));

const tab: Tab = {
  game: 7,
  picture: {
    place: [0],
    tags: [{ name: "White", value: "Ada" }],
    fen: "8/8/8/8/8/8/4k3/7K w - - 0 1",
  } as Tab["picture"],
  bottomSide: "white",
  gameData: "closed",
  sequence: { position: 25, total: 99, open: vi.fn() },
};
class Item {
  constructor(readonly data: { "text/plain": Promise<Blob> }) {}
}
const write = vi.fn<(items: Item[]) => Promise<void>>();

beforeEach(() => {
  state.length = 0;
  write.mockReset().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { write } });
  vi.stubGlobal("ClipboardItem", Item);
  vi.mocked(ask)
    .mockReset()
    .mockResolvedValue({ type: "GamePgn", text: "1. e4 *" });
});

afterEach(() => vi.unstubAllGlobals());

function render(current = tab) {
  nextState = 0;
  return renderToStaticMarkup(
    <BoardPage
      tab={current}
      boards={{
        change: vi.fn(),
        now: () => current,
        selected: () => current.game,
        recentGames: () => [],
        protectCopy: vi.fn(),
        saveTarget: vi.fn(),
        app: { openOnBoard: vi.fn(), tell: vi.fn() },
      }}
      tiles={{
        view: [],
        layout: [],
        layer: () => null,
        comparing: false,
        restore: undefined,
        analysis: { targets: [], add: undefined },
        databases: {
          comparisonTarget: undefined,
          showComparison: undefined,
          closeComparison: undefined,
          addReference: undefined,
        },
      }}
      faces={[]}
      side={undefined}
      focused
    />,
  );
}

function copy(name: "Copy FEN" | "Copy PGN") {
  const menus = vi.mocked(BoardMenus).mock.lastCall?.[0].menus;
  const edit = menus?.find((menu) => menu.name === "Edit");
  const action = edit?.entries.find(
    (entry) => "run" in entry && entry.name === name,
  );
  if (!action || !("run" in action) || action.disabled) throw new Error(name);
  return action.run();
}

test("the result list identifies the game between navigation buttons", () => {
  const page = render();
  expect(page).toContain('aria-label="Game list"');
  expect(page).toContain('aria-label="Previous game"');
  expect(page).toContain(
    'aria-live="polite" aria-atomic="true">Game 25 of 99</span>',
  );
  expect(page).toContain('aria-label="Next game"');
  expect(render({ ...tab, sequence: undefined })).not.toContain(
    'aria-label="Game list"',
  );
});

test.each([
  ["FEN", "8/8/8/8/8/8/4k3/7K w - - 0 1"],
  ["PGN", "1. e4 *"],
] as const)(
  "a refused Copy %s reports the failure on its board until a successful retry",
  async (format, text) => {
    render();
    await copy("Copy FEN");
    expect(render()).toContain("Copied FEN");

    write.mockRejectedValueOnce(new Error("Permission denied"));
    await copy(`Copy ${format}`);
    const page = render();
    expect(page).toContain(
      `role="alert">Could not copy ${format} to the clipboard.</p>`,
    );
    expect(page).not.toContain("Copied ");
    expect(
      render({ ...tab, game: 8, picture: { ...tab.picture } }),
    ).not.toContain('role="alert"');

    render();
    await copy(`Copy ${format}`);
    const retry = render();
    expect(retry).toContain(`Copied ${format}`);
    expect(retry).not.toContain('role="alert"');
    const contents = await write.mock.lastCall?.[0][0]?.data["text/plain"];
    expect(await contents?.text()).toBe(text);
  },
);

test("a missing clipboard still produces a board alert", async () => {
  vi.stubGlobal("navigator", {});
  render();
  await copy("Copy FEN");
  expect(render()).toContain("Could not copy FEN to the clipboard.");
});

test("a PGN export error survives a clipboard refusal before the data is read", async () => {
  vi.mocked(ask).mockResolvedValueOnce({
    type: "GamePgn",
    error: "invalid FEN would discard the move text",
  });
  write.mockRejectedValueOnce(new Error("Permission denied"));
  render();
  await copy("Copy PGN");
  const page = render();
  expect(page).toContain(
    'role="alert">This game cannot be written as PGN. invalid FEN would discard the move text</p>',
  );
  expect(page).not.toContain("Copied PGN");
});

test("an empty PGN export never confirms a copy even if the clipboard resolves", async () => {
  vi.mocked(ask).mockResolvedValueOnce({ type: "GamePgn", text: null });
  render();
  await copy("Copy PGN");
  expect(ask).toHaveBeenCalledWith({ type: "GamePgn", game: 7 });
  const page = render();
  expect(page).toContain("There is no PGN to copy.");
  expect(page).not.toContain("Copied PGN");
});

test("a late clipboard success cannot replace a newer failure", async () => {
  let finish = () => {};
  write.mockReturnValueOnce(
    new Promise<void>((resolve) => {
      finish = resolve;
    }),
  );
  render();
  const first = copy("Copy PGN");
  expect(write).toHaveBeenCalledOnce();
  write.mockRejectedValueOnce(new Error("Permission denied"));
  await copy("Copy FEN");
  finish();
  await first;
  const page = render();
  expect(page).toContain("Could not copy FEN to the clipboard.");
  expect(page).not.toContain("Copied PGN");
});
