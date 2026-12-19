import { Children, isValidElement, type ReactNode } from "react";
import { beforeEach, expect, test, vi } from "vitest";
import { isSaveKey } from "../component";
import type { GamePicture } from "../generated/GamePicture";
import type { NotationMove } from "../generated/NotationMove";
import { answersOnTheirWay, ask, finishRequests, prepareToClose } from "../ipc";
import { boardSession } from "./boardSession";
import { PositionPanel } from "./PositionPanel";
import {
  activeSplit,
  apply,
  applyPosition,
  browseGames,
  type Change,
  closeOrAsk,
  closeTab,
  continuations,
  gameOf,
  openTab,
  placeToAskFor,
  refusedSaveLine,
  reopenRecent,
  type Shown,
  save,
  sectionKey,
  sectionTab,
  setTag,
  splitFor,
  tabName,
  toolForKey,
} from "./tabs";

vi.mock("../ipc", () => ({
  ask: vi.fn(),
  answersOnTheirWay: vi.fn(),
  finishRequests: vi.fn(),
  prepareToClose: vi.fn(),
}));

beforeEach(() => {
  vi.mocked(ask).mockReset();
  vi.mocked(answersOnTheirWay).mockReset();
  vi.mocked(finishRequests).mockReset();
  vi.mocked(prepareToClose).mockReset();
});

// The tab state hands a picture on and reads none of its fields. With one field here, a new
// field of the picture in Rust does not break this test.
const picture = {
  fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
} as GamePicture;
const pictureAfterE4 = {
  fen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
} as GamePicture;

function tabState(atStart: Shown) {
  let shown = atStart;
  return {
    change: (next: Change) => {
      shown = apply(shown, next);
    },
    shown: () => shown,
  };
}

test("only a chosen section follows the player to a board or document", () => {
  const { change, shown } = tabState({
    tabs: [],
    shownTab: undefined,
    page: "Home",
  });
  expect(sectionTab(shown())).toBe("Home");
  change({ type: "openTab", game: 1, picture });
  expect(sectionTab(shown())).toBeUndefined();
  change({ type: "showPage", page: "Home" });
  change({ type: "showTab", game: 1 });
  expect(sectionTab(shown())).toBe("Home");
  change({ type: "showPage", page: "Events" });
  expect(sectionTab(shown())).toBe("Events");
  change({ type: "showPage", page: "Engines" });
  change({
    type: "openDocument",
    document: { path: "lesson.pgn", title: "Lesson", page: "Files" },
  });
  change({ type: "showTab", game: 1 });
  expect(sectionTab(shown())).toBe("Engines");
  expect(shown().documents?.map((d) => d.path)).toEqual(["lesson.pgn"]);
  change({
    type: "RestoreBoards",
    boards: [{ game: 1, picture: pictureAfterE4 }],
    selected: 1,
  });
  expect(sectionTab(shown())).toBeUndefined();
  expect(shown().tabs[0]?.picture).toBe(pictureAfterE4);
});

test("a section moves to either side of the last board without replacing a game", () => {
  const { change, shown } = tabState({
    tabs: [],
    shownTab: undefined,
    page: "Home",
  });
  change({ type: "openTab", game: 1, picture });
  change({ type: "openTab", game: 2, picture: pictureAfterE4 });
  change({ type: "showPage", page: "Home" });
  expect(splitFor(shown(), sectionKey, 0)).toEqual([sectionKey, 2]);
  expect(activeSplit(shown())).toBeUndefined();
  change({ type: "placeSection", side: 0 });
  expect(activeSplit(shown())).toEqual([sectionKey, 2]);
  change({ type: "showPage", page: "Engines" });
  change({ type: "showTab", game: 1 });
  expect(activeSplit(shown())).toEqual([sectionKey, 1]);
  change({ type: "placeSection", side: 1 });
  expect(activeSplit(shown())).toEqual([1, sectionKey]);
  expect(shown().page).toBe("Engines");
  change({ type: "toggleSplit" });
  expect(shown().split).toBeUndefined();
  expect(shown().tabs.map((t) => t.picture)).toEqual([picture, pictureAfterE4]);
  change({ type: "showTab", game: 2 });
  change({ type: "placeSection", side: 1 });
  expect(activeSplit(shown())).toEqual([2, sectionKey]);
  change({
    type: "openDocument",
    document: { path: "lesson.pgn", title: "Lesson", page: "Files" },
  });
  expect(activeSplit(shown())).toEqual([2, "lesson.pgn"]);
  change({ type: "placeSection", side: 0 });
  expect(activeSplit(shown())).toEqual([sectionKey, 2]);
  expect(shown().documentPath).toBeUndefined();
  expect(shown().page).toBe("Engines");
  change({ type: "closeTab", game: 2 });
  expect(activeSplit(shown())).toBeUndefined();
  expect(shown().tabs.map((t) => t.game)).toEqual([1]);
});

test.each([
  { path: "study.pgn", title: "Study", page: "Files" },
  { path: "games.zobrist", title: "Games", page: "Databases" },
] as const)(
  "dragging a restored board after closing $page keeps the chosen section",
  (document) => {
    const { change, shown } = tabState({
      tabs: [],
      shownTab: undefined,
      page: "Home",
    });
    change({
      type: "RestoreBoards",
      boards: [{ game: 7, picture: pictureAfterE4 }],
      selected: 7,
    });
    change({ type: "showPage", page: "Engines" });
    change({ type: "openDocument", document });
    change({ type: "showTab", game: 7 });
    expect(shown().documentPath).toBe(document.path);
    change({ type: "closeDocument", path: document.path });
    expect(shown().shownTab).toBe(7);
    expect(shown().documentPath).toBeUndefined();
    change({ type: "placeTab", game: 7, side: 0 });
    expect(activeSplit(shown())).toEqual([7, sectionKey]);
    expect(sectionTab(shown())).toBe("Engines");
    expect(shown().page).toBe("Engines");
    expect(shown().tabs[0]?.picture).toBe(pictureAfterE4);
  },
);

test("Layout pairs a lone restored board with the selected section and returns to the board", () => {
  const { change, shown } = tabState({
    tabs: [],
    shownTab: undefined,
    page: "Home",
  });
  change({
    type: "RestoreBoards",
    boards: [{ game: 7, picture: pictureAfterE4 }],
    selected: 7,
  });
  change({ type: "toggleSplit" });
  expect(activeSplit(shown())).toBeUndefined();
  change({ type: "showPage", page: "Engines" });
  change({ type: "showTab", game: 7 });
  change({ type: "toggleSplit" });
  expect(activeSplit(shown())).toEqual([sectionKey, 7]);
  expect(shown().page).toBe("Engines");
  change({ type: "toggleSplit" });
  expect(activeSplit(shown())).toBeUndefined();
  expect(sectionTab(shown())).toBe("Engines");
  expect(shown().shownTab).toBe(7);
  expect(shown().tabs.map((tab) => tab.picture)).toEqual([pictureAfterE4]);
});

test("Events hides a two-board split until a board regains focus", () => {
  const { change, shown } = tabState({
    tabs: [],
    shownTab: undefined,
    page: "Home",
  });
  change({ type: "openTab", game: 1, picture });
  change({ type: "openTab", game: 2, picture: pictureAfterE4 });
  change({ type: "toggleSplit" });
  expect(activeSplit(shown())).toEqual([1, 2]);
  change({ type: "showPage", page: "Events" });
  expect(sectionTab(shown())).toBe("Events");
  expect(activeSplit(shown())).toBeUndefined();
  expect(shown().shownTab).toBeUndefined();
  change({ type: "showTab", game: 2 });
  expect(activeSplit(shown())).toEqual([1, 2]);
  expect(shown().tabs.map((tab) => tab.picture)).toEqual([
    picture,
    pictureAfterE4,
  ]);
});

test("the section menu toggles a split with the last active board", () => {
  const { change, shown } = tabState({
    tabs: [],
    shownTab: undefined,
    page: "Home",
  });
  change({ type: "openTab", game: 1, picture });
  change({ type: "openTab", game: 2, picture: pictureAfterE4 });
  change({ type: "showPage", page: "Engines" });
  change({ type: "toggleSplit" });
  expect(activeSplit(shown())).toEqual([sectionKey, 2]);
  change({ type: "toggleSplit" });
  expect(activeSplit(shown())).toBeUndefined();
  expect(shown().shownTab).toBeUndefined();
  expect(sectionTab(shown())).toBe("Engines");
  expect(shown().tabs.map((tab) => tab.picture)).toEqual([
    picture,
    pictureAfterE4,
  ]);
});

test("a second drop from single view still uses the board that was beside the section", () => {
  const { change, shown } = tabState({
    tabs: [],
    shownTab: undefined,
    page: "Home",
  });
  change({ type: "openTab", game: 1, picture });
  change({ type: "openTab", game: 2, picture: pictureAfterE4 });
  change({ type: "showPage", page: "Engines" });
  change({ type: "placeSection", side: 1 });
  change({ type: "toggleSplit" });
  change({ type: "placeSection", side: 0 });
  expect(activeSplit(shown())).toEqual([sectionKey, 2]);
});

test("dragging a background board beside the start page keeps the Files tab", () => {
  const { change, shown } = tabState({
    tabs: [],
    shownTab: undefined,
    page: "Home",
  });
  change({ type: "openTab", game: 1, picture, background: true });
  change({ type: "placeTab", game: 1, side: 0 });
  expect(activeSplit(shown())).toEqual([1, sectionKey]);
  expect(sectionTab(shown())).toBe("Home");
});

test("closing the focused game beside a section returns to its source document", () => {
  const { change, shown } = tabState({
    tabs: [],
    shownTab: undefined,
    page: "Home",
  });
  const document = {
    path: "games.pgn",
    title: "Games",
    page: "Files",
  } as const;
  change({ type: "openDocument", document });
  change({ type: "openTab", game: 1, picture, fromDocument: document.path });
  change({ type: "showPage", page: "Engines" });
  change({ type: "placeSection", side: 1 });
  change({ type: "showTab", game: 1 });
  change({ type: "closeTab", game: 1 });
  expect(shown().documentPath).toBe("games.pgn");
  expect(sectionTab(shown())).toBe("Engines");
  expect(shown().split).toBeUndefined();
});

test("a background file and game leave the list selected, closing its board returns to that list", () => {
  const { change, shown } = tabState({
    tabs: [],
    shownTab: undefined,
    page: "Home",
  });
  const one = { path: "a/db.zobrist", title: "db", page: "Databases" } as const;
  const two = { ...one, path: "b/db.zobrist" };
  change({ type: "openTab", game: 1, picture });
  change({ type: "openDocument", document: one });
  change({ type: "openDocument", document: two, background: true });
  change({ type: "openDocument", document: one });
  expect(shown().documents).toEqual([one, two]);
  expect(shown().documentPath).toBe(one.path);
  expect(shown().shownTab).toBeUndefined();
  change({
    type: "openTab",
    game: 2,
    picture,
    fromDocument: one.path,
    background: true,
  });
  expect(shown().shownTab).toBeUndefined();
  change({ type: "openDocument", document: two });
  change({ type: "showTab", game: 2 });
  change({ type: "closeTab", game: 2 });
  expect(shown().documentPath).toBe(one.path);
  expect(shown().shownTab).toBeUndefined();
  change({ type: "closeDocument", path: two.path });
  expect(shown().documentPath).toBe(one.path);
  change({ type: "closeDocument", path: one.path });
  expect(shown().page).toBe("Home");
  expect(shown().documentPath).toBeUndefined();
  expect(shown().tabs.map((t) => t.game)).toEqual([1]);
});

test("a list stays beside the selected board while browsing and closing games", () => {
  const { change, shown } = tabState({
    tabs: [],
    shownTab: undefined,
    page: "Home",
  });
  const document = {
    path: "Corr.zobrist",
    title: "Corr",
    page: "Databases",
  } as const;
  change({ type: "openTab", game: 1, picture });
  change({ type: "openDocument", document });
  change({ type: "toggleSplit" });
  expect(shown().split).toEqual(["Corr.zobrist", 1]);
  change({ type: "openTab", game: 2, picture, fromDocument: document.path });
  expect(shown().split).toEqual(["Corr.zobrist", 2]);
  expect(shown().shownTab).toBe(2);
  change({ type: "openDocument", document });
  change({
    type: "openTab",
    game: 3,
    picture,
    fromDocument: document.path,
    background: true,
  });
  expect(shown().split).toEqual(["Corr.zobrist", 2]);
  expect(shown().shownTab).toBeUndefined();
  change({ type: "placeTab", game: 2, side: 0 });
  expect(shown().split).toEqual([2, "Corr.zobrist"]);
  change({ type: "showTab", game: 1 });
  expect(shown().split).toEqual([1, "Corr.zobrist"]);
  change({ type: "closeTab", game: 1 });
  expect(shown().shownTab).toBeUndefined();
  expect(shown().documentPath).toBe(document.path);
  expect(shown().split).toBeUndefined();
});

test("a document dropped on a board keeps both tabs until the document closes", () => {
  const { change, shown } = tabState({
    tabs: [],
    shownTab: undefined,
    page: "Home",
  });
  const document = { path: "a.pgn", title: "PGN", page: "Files" } as const;
  change({ type: "openDocument", document });
  change({ type: "openTab", game: 4, picture });
  change({ type: "placeDocument", path: document.path, side: 1 });
  expect(shown().split).toEqual([4, "a.pgn"]);
  expect(shown().shownTab).toBeUndefined();
  change({ type: "showPage", page: "Home" });
  change({ type: "showTab", game: 4 });
  expect(shown().split).toEqual([4, "a.pgn"]);
  change({ type: "openDocument", document });
  change({ type: "closeDocument", path: document.path });
  expect(shown().shownTab).toBe(4);
  expect(shown().documentPath).toBeUndefined();
  expect(shown().split).toBeUndefined();
});

test("switching databases keeps the new source next to its game and returns there", () => {
  const { change, shown } = tabState({
    tabs: [],
    shownTab: undefined,
    page: "Home",
  });
  const first = { path: "a.zobrist", title: "A", page: "Databases" } as const;
  const second = { ...first, path: "b.zobrist", title: "B" };
  change({ type: "openTab", game: 1, picture });
  change({ type: "openDocument", document: first });
  change({ type: "toggleSplit" });
  change({ type: "openDocument", document: second });
  change({ type: "openTab", game: 2, picture, fromDocument: second.path });
  expect(shown().split).toEqual(["b.zobrist", 2]);
  change({ type: "closeTab", game: 2 });
  expect(shown().shownTab).toBeUndefined();
  expect(shown().documentPath).toBe(second.path);
});

test("split keeps both positions and focuses the selected game without moving it", () => {
  const { change, shown } = tabState({
    tabs: [],
    shownTab: undefined,
    page: "Home",
  });
  change({ type: "openTab", game: 7, picture });
  change({ type: "toggleSplit" });
  expect(shown().split).toBeUndefined();
  change({ type: "openTab", game: 8, picture });
  change({ type: "toggleSplit" });
  expect(shown().split).toEqual([7, 8]);
  expect(shown().shownTab).toBe(8);
  change({ type: "showTab", game: 7 });
  change({ type: "drawPlace", game: 7, picture: pictureAfterE4 });
  change({ type: "turnBoard", game: 8 });
  expect(shown().split).toEqual([7, 8]);
  expect(shown().shownTab).toBe(7);
  change({ type: "toggleSplit" });
  expect(shown().split).toBeUndefined();
  expect(shown().shownTab).toBe(7);
  expect(
    shown().tabs.map(({ game, picture, bottomSide }) => [
      game,
      picture,
      bottomSide,
    ]),
  ).toEqual([
    [7, pictureAfterE4, "white"],
    [8, picture, "black"],
  ]);
});

test("dragging tabs can create, swap and replace either side without losing another game", () => {
  const { change, shown } = tabState({
    tabs: [],
    shownTab: undefined,
    page: "Home",
  });
  for (const game of [1, 2, 3]) change({ type: "openTab", game, picture });
  change({ type: "placeTab", game: 1, side: 0 });
  expect(shown().split).toEqual([1, 3]);
  expect(shown().shownTab).toBe(1);
  change({ type: "placeTab", game: 3, side: 0 });
  expect(shown().split).toEqual([3, 1]);
  change({ type: "placeTab", game: 2, side: 1 });
  expect(shown().split).toEqual([3, 2]);
  expect(shown().shownTab).toBe(2);
  change({ type: "showPage", page: "Home" });
  expect(shown().shownTab).toBeUndefined();
  change({ type: "showTab", game: 3 });
  expect(shown().split).toEqual([3, 2]);
  change({ type: "showTab", game: 1 });
  expect(shown().split).toEqual([1, 2]);
  change({ type: "closeTab", game: 3 });
  expect(shown().split).toEqual([1, 2]);
  change({ type: "askToClose", game: 1 });
  expect(shown().split).toEqual([1, 2]);
  change({ type: "closeTab", game: 1 });
  expect(shown().split).toBeUndefined();
  expect(shown().shownTab).toBe(2);
});

test("browsing and opening another tab affect only the focused half", () => {
  const { change, shown } = tabState({
    tabs: [],
    shownTab: undefined,
    page: "Home",
  });
  for (const game of [1, 2, 3]) change({ type: "openTab", game, picture });
  change({ type: "showTab", game: 1 });
  change({ type: "toggleSplit" });
  expect(shown().split).toEqual([1, 2]);
  change({ type: "openTab", game: 4, picture: pictureAfterE4, replace: 1 });
  expect(shown().split).toEqual([4, 2]);
  change({ type: "openTab", game: 5, picture });
  expect(shown().split).toEqual([5, 2]);
  expect(shown().tabs.map(({ game }) => game)).toEqual([4, 2, 3, 5]);
  change({ type: "closeTab", game: 5 });
  expect(shown().shownTab).toBe(2);
  expect(shown().split).toBeUndefined();
});

test("a match that arrives after focus moves to the other board opens in the background", () => {
  const { change, shown } = tabState({
    tabs: [],
    shownTab: undefined,
    page: "Home",
  });
  for (const game of [1, 2]) change({ type: "openTab", game, picture });
  change({ type: "toggleSplit" });
  change({ type: "showTab", game: 1 });
  change({ type: "openTab", game: 3, origin: 2, picture: pictureAfterE4 });
  expect(shown().shownTab).toBe(1);
  expect(shown().split).toEqual([1, 2]);
  expect(shown().tabs.map(({ game }) => game)).toEqual([1, 2, 3]);
});

test("a game opened from a page uses the half that had focus before leaving the boards", () => {
  const { change, shown } = tabState({
    tabs: [],
    shownTab: undefined,
    page: "Home",
  });
  for (const game of [1, 2, 3]) change({ type: "openTab", game, picture });
  change({ type: "showTab", game: 1 });
  change({ type: "toggleSplit" });
  change({ type: "showPage", page: "Files" });
  change({ type: "showPage", page: "Databases" });
  change({ type: "openTab", game: 4, picture });
  expect(shown().split).toEqual([4, 2]);
  change({ type: "showPage", page: "Databases" });
  change({ type: "showTab", game: 3 });
  expect(shown().split).toEqual([3, 2]);
  change({ type: "showTab", game: 2 });
  change({ type: "showPage", page: "Files" });
  change({ type: "showTab", game: 1 });
  expect(shown().split).toEqual([3, 1]);
});

test("temporary panels and board orientation stay with the individual game in a split", () => {
  const { change, shown } = tabState({
    tabs: [],
    shownTab: undefined,
    page: "Home",
  });
  for (const game of [1, 2]) change({ type: "openTab", game, picture });
  change({ type: "toggleSplit" });
  change({ type: "turnBoard", game: 2 });
  change({
    type: "setPanel",
    game: 2,
    panel: { type: "paste", text: "1. e4 *" },
  });
  change({ type: "showTab", game: 1 });
  change({ type: "openTab", game: 3, picture });
  change({ type: "toggleSplit" });
  expect(
    shown().tabs.map(({ game, bottomSide, panel }) => [
      game,
      bottomSide,
      panel,
    ]),
  ).toEqual([
    [1, "white", undefined],
    [2, "black", { type: "paste", text: "1. e4 *" }],
    [3, "white", undefined],
  ]);
});

function openButton(node: ReactNode): (() => Promise<void>) | undefined {
  if (
    !isValidElement<{ children: ReactNode; onClick?: () => Promise<void> }>(
      node,
    )
  )
    return;
  if (node.type === "button" && node.props.children === "Open as new game")
    return node.props.onClick;
  for (const child of Children.toArray(node.props.children)) {
    const open = openButton(child);
    if (open) return open;
  }
  return undefined;
}

test("a pasted game that finishes on the other board opens in the background", async () => {
  const { change, shown } = tabState({
    tabs: [],
    shownTab: undefined,
    page: "Home",
  });
  for (const game of [1, 2]) change({ type: "openTab", game, picture });
  change({ type: "toggleSplit" });
  change({ type: "showTab", game: 1 });
  change({
    type: "setPanel",
    game: 1,
    panel: { type: "paste", text: "1. e4 *" },
  });
  const [tab] = shown().tabs;
  if (!tab) throw new Error("Missing first board");
  const panel = PositionPanel({
    tab,
    now: () => tab,
    change,
    onEditSetup: vi.fn(),
  });
  const open = openButton(panel);
  if (!open) throw new Error("Missing Open as new game");
  vi.mocked(ask).mockResolvedValueOnce({
    type: "OpenPgnText",
    opened: { game: 3, picture: pictureAfterE4, problem: null },
  });
  const parsed = open();
  change({ type: "showTab", game: 2 });
  await parsed;
  expect(shown().shownTab).toBe(2);
  expect(shown().split).toEqual([1, 2]);
  expect(shown().tabs.map(({ game }) => game)).toEqual([1, 2, 3]);
  expect(shown().tabs[0]?.panel).toBeUndefined();
});

test("a background match keeps the current board editor open even when focus did not move", () => {
  const { change, shown } = tabState({
    tabs: [],
    shownTab: undefined,
    page: "Home",
  });
  for (const game of [1, 2]) change({ type: "openTab", game, picture });
  change({ type: "toggleSplit" });
  change({ type: "setGameData", game: 2, gameData: "open" });
  change({
    type: "openTab",
    game: 3,
    origin: 2,
    background: true,
    picture: pictureAfterE4,
  });
  expect(shown().shownTab).toBe(2);
  expect(shown().split).toEqual([1, 2]);
  expect(shown().tabs[1]?.gameData).toBe("open");
  expect(shown().tabs.map(({ game }) => game)).toEqual([1, 2, 3]);
});

test("a delayed board match does not close a game data draft", () => {
  const { change, shown } = tabState({
    tabs: [],
    shownTab: undefined,
    page: "Home",
  });
  change({ type: "openTab", game: 1, picture });
  change({ type: "setGameData", game: 1, gameData: "open" });
  change({ type: "openTab", game: 2, origin: 1, picture: pictureAfterE4 });
  expect(shown().shownTab).toBe(1);
  expect(shown().tabs[0]?.gameData).toBe("open");
  expect(shown().tabs.map((tab) => tab.game)).toEqual([1, 2]);
});

test("closing the next game returns to the list even when the edited game stayed open", async () => {
  const { change, shown } = tabState({
    tabs: [],
    shownTab: undefined,
    page: "Home",
  });
  const document = {
    path: "a.zobrist",
    title: "A",
    page: "Databases",
  } as const;
  const open = vi.fn().mockResolvedValue({ game: 2, picture });
  change({ type: "openDocument", document });
  change({
    type: "openTab",
    game: 1,
    picture,
    fromDocument: document.path,
    sequence: { position: 1, total: 2, open },
  });
  change({ type: "drawPicture", game: 1, picture: pictureAfterE4 });
  await browseGames(
    1,
    1,
    (id) => shown().tabs.find((item) => item.game === id),
    () => shown().shownTab,
    change,
  );
  expect(shown().shownTab).toBe(2);
  change({ type: "closeTab", game: 2 });
  expect(shown().shownTab).toBeUndefined();
  expect(shown().documentPath).toBe(document.path);
  expect(shown().tabs.map((tab) => tab.game)).toEqual([1]);
  expect(shown().tabs[0]?.picture).toBe(pictureAfterE4);
});

test("browsing keeps the orientation, replaces only the untouched copy and stops at both ends", async () => {
  const { change, shown } = tabState({
    tabs: [],
    shownTab: undefined,
    page: "Home",
  });
  const open = vi.fn().mockResolvedValue({ game: 2, picture: pictureAfterE4 });
  const now = (id: number) => shown().tabs.find((item) => item.game === id);
  const selected = () => shown().shownTab;
  change({
    type: "openTab",
    game: 1,
    picture,
    sequence: { position: 1, total: 2, open },
  });
  change({ type: "turnBoard", game: 1 });
  await browseGames(1, -1, now, selected, change);
  expect(open).not.toHaveBeenCalled();
  await browseGames(1, 1, now, selected, change);
  expect(shown().tabs.map((t) => t.game)).toEqual([2]);
  expect(now(2)?.sequence?.position).toBe(2);
  expect(now(2)?.bottomSide).toBe("black");
  expect(ask).toHaveBeenCalledWith({ type: "CloseGame", game: 1 });
  await browseGames(2, 1, now, selected, change);
  expect(open).toHaveBeenCalledExactlyOnceWith(2);
});

test("Next game preserves the board with an open draft and close question", async () => {
  const { change, shown } = tabState({
    tabs: [],
    shownTab: undefined,
    page: "Home",
  });
  const open = vi.fn().mockResolvedValue({ game: 2, picture });
  const now = (id: number) => shown().tabs.find((item) => item.game === id);
  change({
    type: "openTab",
    game: 1,
    picture,
    sequence: { position: 1, total: 2, open },
  });
  change({ type: "askToClose", game: 1 });
  await browseGames(
    1,
    1,
    now,
    () => shown().shownTab,
    change,
    undefined,
    () => shown().asksToClose === 1,
  );
  expect(shown().tabs.map((tab) => tab.game)).toEqual([1, 2]);
  expect(shown().asksToClose).toBe(1);
  expect(ask).not.toHaveBeenCalled();
  change({ type: "keepTab" });
  expect(shown().asksToClose).toBeUndefined();
});

test("a late edit keeps its tab and switching away discards only the new copy", async () => {
  const { change, shown } = tabState({
    tabs: [],
    shownTab: undefined,
    page: "Home",
  });
  const open = vi
    .fn()
    .mockResolvedValueOnce({ game: 2, picture })
    .mockResolvedValueOnce({ game: 3, picture });
  const now = (id: number) => shown().tabs.find((item) => item.game === id);
  const selected = () => shown().shownTab;
  change({
    type: "openTab",
    game: 1,
    picture,
    sequence: { position: 1, total: 3, open },
  });
  vi.mocked(answersOnTheirWay).mockReturnValueOnce(
    Promise.resolve().then(() =>
      change({ type: "drawPicture", game: 1, picture: pictureAfterE4 }),
    ),
  );
  await browseGames(1, 1, now, selected, change);
  expect(shown().tabs.map((t) => t.game)).toEqual([1, 2]);
  expect(now(1)?.picture).toBe(pictureAfterE4);
  expect(ask).not.toHaveBeenCalled();
  const opening = browseGames(2, 1, now, selected, change);
  change({ type: "showTab", game: 1 });
  await opening;
  expect(selected()).toBe(1);
  expect(shown().tabs.map((t) => t.game)).toEqual([1, 2]);
  expect(ask).toHaveBeenCalledWith({ type: "CloseGame", game: 3 });
});

test("renewed input or unmount cancels a late result even after returning to the same tab", async () => {
  const { change, shown } = tabState({
    tabs: [],
    shownTab: undefined,
    page: "Home",
  });
  const selected = () => shown().shownTab;
  const now = (id: number) => shown().tabs.find((t) => t.game === id);
  change({
    type: "openTab",
    game: 1,
    picture,
    sequence: {
      position: 1,
      total: 2,
      open: async () => ({ game: 2, picture }),
    },
  });
  const pending = new AbortController();
  const reply = browseGames(1, 1, now, selected, change, pending.signal);
  pending.abort();
  await reply;
  expect(shown().tabs.map((t) => t.game)).toEqual([1]);
  expect(ask).toHaveBeenCalledWith({ type: "CloseGame", game: 2 });
});

test("queued move delivery keeps the earlier game when a copy opens immediately", async () => {
  const { change, shown } = tabState({
    tabs: [],
    shownTab: undefined,
    page: "Home",
  });
  const selected = () => shown().shownTab;
  const now = (id: number) => shown().tabs.find((t) => t.game === id);
  change({
    type: "openTab",
    game: 1,
    picture,
    sequence: {
      position: 1,
      total: 2,
      open: async () => ({ game: 2, picture }),
    },
  });
  setTimeout(
    () => change({ type: "drawPicture", game: 1, picture: pictureAfterE4 }),
    0,
  );
  await browseGames(1, 1, now, selected, change);
  expect(shown().tabs.map((t) => t.game)).toEqual([1, 2]);
  expect(now(1)?.picture).toBe(pictureAfterE4);
});

function sessionWindow() {
  const view = tabState({ tabs: [], shownTab: undefined, page: "Home" });
  const report = vi.fn();
  const session = boardSession(view.shown, report);
  const change = (next: Change) => {
    const before = view.shown();
    view.change(next);
    session.changed(before, next);
  };
  change({
    type: "RestoreBoards",
    boards: [{ game: 7, picture: { ...picture, place: [] } }],
    selected: 7,
  });
  return { change, session, report };
}

test("a burst of edits asks for one checkpoint and an idle board asks for none", async () => {
  vi.useFakeTimers();
  try {
    const { change } = sessionWindow();
    await vi.advanceTimersByTimeAsync(1000);
    change({ type: "turnBoard", game: 7 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(ask).not.toHaveBeenCalled();

    vi.mocked(ask).mockResolvedValueOnce({
      type: "SetComment",
      picture: { ...picture, place: [] },
    });
    await gameOf({ game: 7, picture }, change).edit({
      type: "SetComment",
      text: "Final move",
    });
    await vi.advanceTimersByTimeAsync(200);
    change({
      type: "drawPlace",
      game: 7,
      picture: { ...pictureAfterE4, place: [0] },
    });
    await vi.advanceTimersByTimeAsync(200);
    change({
      type: "drawPlace",
      game: 7,
      picture: { ...picture, place: [0, 0] },
    });
    expect(ask).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    change({ type: "showTab", game: 7 });
    change({
      type: "drawPlace",
      game: 7,
      picture: { ...picture, place: [0, 0] },
    });
    await vi.advanceTimersByTimeAsync(1000);
    expect(vi.mocked(ask).mock.calls).toEqual([
      [{ type: "SetComment", game: 7, text: "Final move" }],
      [{ type: "CheckpointBoards", boards: [7], selected: 7 }],
    ]);
  } finally {
    vi.useRealTimers();
  }
});

test("closing waits for a pending board without sending a late checkpoint", async () => {
  vi.useFakeTimers();
  try {
    const { change, session } = sessionWindow();
    let finish = () => {};
    const actions = new Promise<void>((resolve) => {
      finish = resolve;
    });
    vi.mocked(finishRequests).mockReturnValue(actions);
    vi.mocked(prepareToClose).mockReturnValue(actions);
    change({ type: "showPage", page: "Home" });
    await vi.advanceTimersByTimeAsync(1000);
    const closed = session.quit(new AbortController().signal, vi.fn());
    change({ type: "openTab", game: 8, picture });
    expect(ask).not.toHaveBeenCalled();
    finish();
    await closed;
    await vi.advanceTimersByTimeAsync(1000);
    expect(vi.mocked(ask).mock.calls).toEqual([
      [{ type: "QuitWithBoards", boards: [7, 8], selected: 8 }],
    ]);
  } finally {
    vi.useRealTimers();
  }
});

test("a tab opens with the game that Rust answered and closes that game with itself", async () => {
  const { change, shown } = tabState({
    tabs: [],
    page: "Home",
    shownTab: undefined,
  });
  vi.mocked(ask).mockResolvedValueOnce({ type: "NewGame", game: 7, picture });

  await openTab(change);

  expect(vi.mocked(ask).mock.calls).toEqual([[{ type: "NewGame" }]]);
  expect(shown()).toEqual({
    tabs: [
      {
        game: 7,
        picture,
        bottomSide: "white",
        gameData: "closed",
        fresh: true,
      },
    ],
    page: "Home",
    shownTab: 7,
  });

  closeTab(7, change);

  expect(vi.mocked(ask).mock.calls).toEqual([
    [{ type: "NewGame" }],
    [{ type: "CloseGame", game: 7 }],
  ]);
  expect(shown()).toEqual({ tabs: [], page: "Home", shownTab: undefined });
});

test("boards reopen in order and Home stays visible when no board was selected", () => {
  const { change, shown } = tabState({
    tabs: [],
    page: "Home",
    shownTab: undefined,
  });
  const boards = [
    { game: 11, picture: pictureAfterE4 },
    { game: 12, picture },
  ];

  change({ type: "RestoreBoards", boards, selected: null });

  expect(shown()).toEqual({
    tabs: [
      {
        game: 11,
        picture: pictureAfterE4,
        bottomSide: "white",
        gameData: "closed",
      },
      { game: 12, picture, bottomSide: "white", gameData: "closed" },
    ],
    page: "Home",
    shownTab: undefined,
  });
  change({ type: "RestoreBoards", boards, selected: 11 });
  expect(shown().shownTab).toBe(11);
});

test("a turn changes the side at the bottom of one tab only", () => {
  const tabs = [
    { game: 1, picture, bottomSide: "white", gameData: "closed" },
    { game: 2, picture, bottomSide: "white", gameData: "closed" },
  ] as const;
  const shown: Shown = { tabs, page: "Home", shownTab: 2 };

  const turnedOnce = apply(shown, { type: "turnBoard", game: 2 });
  const turnedTwice = apply(turnedOnce, { type: "turnBoard", game: 2 });

  expect(turnedOnce.tabs.map((tab) => tab.bottomSide)).toEqual([
    "white",
    "black",
  ]);
  expect(turnedTwice.tabs.map((tab) => tab.bottomSide)).toEqual([
    "white",
    "white",
  ]);
});

test("a move goes to Rust, and its tab takes the picture of the answer", async () => {
  const { change, shown } = tabState({
    tabs: [
      { game: 7, picture, bottomSide: "black", gameData: "closed" },
      { game: 8, picture, bottomSide: "white", gameData: "closed" },
    ],
    page: "Home",
    shownTab: 7,
  });
  vi.mocked(ask).mockResolvedValueOnce({
    type: "PlayMove",
    picture: pictureAfterE4,
  });

  await gameOf({ game: 7, picture }, change).edit({
    type: "PlayMove",
    from: "e2",
    to: "e4",
    promotion: null,
  });

  expect(vi.mocked(ask).mock.calls).toEqual([
    [{ type: "PlayMove", game: 7, from: "e2", to: "e4", promotion: null }],
  ]);
  expect(shown()).toEqual({
    tabs: [
      {
        game: 7,
        picture: pictureAfterE4,
        bottomSide: "black",
        gameData: "closed",
      },
      { game: 8, picture, bottomSide: "white", gameData: "closed" },
    ],
    page: "Home",
    shownTab: 7,
  });
});

test("a move offered by a reference uses the revision that showed it", async () => {
  const view = { ...picture, revision: 12 };
  const change = vi.fn();
  const game = gameOf({ game: 7, picture: view }, change);
  vi.mocked(ask).mockResolvedValueOnce({ type: "PlayMove", picture: null });
  const play = {
    type: "PlayMove",
    from: "d2",
    to: "d4",
    promotion: null,
  } as const;
  await game.edit(play);
  expect(ask).toHaveBeenCalledWith({ ...play, game: 7, revision: 12 });
  expect(change).not.toHaveBeenCalled();
});

test("a refused move and a late navigation reply cannot rewind the visible position", async () => {
  const view = { ...picture, revision: 12, editRevision: 4 };
  const { change, tabNow } = oneTab(view);
  const game = gameOf({ game: 7, picture: view }, change);
  const refused = { ...view, revision: 13, place: [0] };
  vi.mocked(ask).mockResolvedValueOnce({ type: "PlayMove", picture: refused });
  const reply = game.edit({
    type: "PlayMove",
    from: "d2",
    to: "d4",
    promotion: null,
  });
  const latest = { ...view, revision: 14, place: [0, 0] };
  change({ type: "drawPlace", game: 7, picture: latest });
  await reply;
  expect(tabNow(7)?.picture).toBe(latest);
  change({ type: "drawPlace", game: 7, picture: refused });
  expect(tabNow(7)?.picture).toBe(latest);
});

test("an answer without a picture changes no tab", async () => {
  const atStart: Shown = {
    tabs: [{ game: 8, picture, bottomSide: "white", gameData: "closed" }],
    page: "Home",
    shownTab: 8,
  };
  const { change, shown } = tabState(atStart);
  vi.mocked(ask).mockResolvedValueOnce({ type: "PlayMove", picture: null });

  await gameOf({ game: 7, picture }, change).edit({
    type: "PlayMove",
    from: "e2",
    to: "e4",
    promotion: null,
  });

  expect(shown()).toEqual(atStart);
});

test("a walk to a place goes to Rust, and its tab takes the picture of the answer", async () => {
  const { change, shown } = tabState({
    tabs: [{ game: 7, picture, bottomSide: "white", gameData: "closed" }],
    page: "Home",
    shownTab: 7,
  });
  vi.mocked(ask).mockResolvedValueOnce({
    type: "GoTo",
    picture: pictureAfterE4,
  });

  await gameOf({ game: 7, picture }, change).edit({ type: "GoTo", place: [0] });

  expect(vi.mocked(ask).mock.calls).toEqual([
    [{ type: "GoTo", game: 7, place: [0] }],
  ]);
  expect(shown().tabs).toEqual([
    {
      game: 7,
      picture: pictureAfterE4,
      bottomSide: "white",
      gameData: "closed",
    },
  ]);
});

const move = (
  text: string,
  place: number[],
  variations: NotationMove[][] = [],
) => ({ text, place, variations }) as NotationMove;
const notation = [
  move("e4", [0]),
  move(
    "e5",
    [0, 0],
    [[move("c5", [0, 1]), move("Nc3", [0, 1, 0], [[move("Nf3", [0, 1, 1])]])]],
  ),
  move("Nf3", [0, 0, 0]),
];

test("the left arrow leads one move back and stays at the start", () => {
  expect(placeToAskFor("ArrowLeft", { place: [0, 1, 1], notation })).toEqual([
    0, 1,
  ]);
  expect(placeToAskFor("ArrowLeft", { place: [], notation })).toEqual([]);
});

test("the right arrow leads to the first move after the current one", () => {
  expect(placeToAskFor("ArrowRight", { place: [0], notation })).toEqual([0, 0]);
  expect(placeToAskFor("ArrowRight", { place: [0, 1], notation })).toEqual([
    0, 1, 0,
  ]);
});

test("Home leads to the start of the game", () => {
  expect(placeToAskFor("Home", { place: [0, 1, 0], notation })).toEqual([]);
});

test("End leads to the last move of the line that holds the current move", () => {
  expect(placeToAskFor("End", { place: [0], notation })).toEqual([0, 0, 0]);
  expect(placeToAskFor("End", { place: [0, 1], notation })).toEqual([0, 1, 0]);
  expect(placeToAskFor("End", { place: [0, 1, 1], notation })).toEqual([
    0, 1, 1,
  ]);
});

test("End leads from the start to the last move of the main line", () => {
  expect(placeToAskFor("End", { place: [], notation })).toEqual([0, 0, 0]);
  expect(placeToAskFor("End", { place: [], notation: [] })).toEqual([]);
});

test("another key leads nowhere", () => {
  expect(placeToAskFor("a", { place: [0], notation })).toBeUndefined();
});

test("nested alternatives on the same ply use the places from the notation", () => {
  const tree = [
    move("e4", [0]),
    move(
      "e5",
      [0, 0],
      [
        [move("c5", [0, 1], [[move("e6", [0, 2]), move("d4", [0, 2, 0])]])],
        [move("c6", [0, 3])],
      ],
    ),
  ];
  expect(
    continuations({ notation: tree, place: [0] }).map((move) => move.text),
  ).toEqual(["e5", "c5", "e6", "c6"]);
  const french = { notation: tree, place: [0, 2] };
  expect(placeToAskFor("End", french)).toEqual([0, 2, 0]);
  expect(continuations(french).map((move) => move.place)).toEqual([[0, 2, 0]]);
  expect(placeToAskFor("End", { notation: tree, place: [0, 3] })).toEqual([
    0, 3,
  ]);
});

test("the continuation picker lists only the replies to this position", () => {
  const lines = [
    move("e4", [0], [[move("d4", [1]), move("d5", [1, 0])]]),
    ...notation.slice(1),
  ];
  const replies = (place: number[]) =>
    continuations({ notation: lines, place }).map(({ text, place }) => [
      text,
      place,
    ]);
  expect(replies([])).toEqual([
    ["e4", [0]],
    ["d4", [1]],
  ]);
  expect(replies([0])).toEqual([
    ["e5", [0, 0]],
    ["c5", [0, 1]],
  ]);
  expect(replies([0, 1])).toEqual([
    ["Nc3", [0, 1, 0]],
    ["Nf3", [0, 1, 1]],
  ]);
  expect(replies([0, 1, 1])).toEqual([]);
  expect(replies([1])).toEqual([["d5", [1, 0]]]);
  expect(replies([1, 0])).toEqual([]);
});

const withPlayers = (white: string | undefined, black: string | undefined) =>
  ({
    tags: [
      { name: "Event", value: "Example" },
      ...(white === undefined ? [] : [{ name: "White", value: white }]),
      ...(black === undefined ? [] : [{ name: "Black", value: black }]),
    ],
  }) as GamePicture;

test("a tab has the names of both players, and the name New game until both are set", () => {
  expect(tabName(withPlayers("Alpha", "Beta"))).toBe("Alpha - Beta");
  expect(tabName(withPlayers("Alpha", undefined))).toBe("New game");
  expect(tabName(withPlayers(undefined, "Beta"))).toBe("New game");
  expect(tabName(withPlayers(undefined, undefined))).toBe("New game");
});

test("a text of the game data goes to Rust, and the answer says whether Rust took it", async () => {
  const atStart = withPlayers("Alpha", undefined);
  const tab = {
    game: 7,
    picture: atStart,
    bottomSide: "white",
    gameData: "closed",
  } as const;
  const { change, shown } = tabState({
    tabs: [tab],
    page: "Home",
    shownTab: 7,
  });
  const taken = withPlayers("Alpha", "Beta");
  vi.mocked(ask).mockResolvedValueOnce({ type: "SetTag", picture: taken });

  expect(await setTag(gameOf(tab, change), "Black", "Beta")).toBe(true);
  expect(vi.mocked(ask).mock.calls).toEqual([
    [{ type: "SetTag", game: 7, tag: "Black", text: "Beta" }],
  ]);
  expect(shown().tabs[0]?.picture).toBe(taken);

  // Rust answers a text that it refused with the tag as it was.
  vi.mocked(ask).mockResolvedValueOnce({ type: "SetTag", picture: atStart });
  expect(await setTag(gameOf(tab, change), "Date", "26.11.2026")).toBe(false);
  expect(shown().tabs[0]?.picture).toBe(atStart);

  vi.mocked(ask).mockResolvedValueOnce({ type: "SetTag", picture: null });
  expect(await setTag(gameOf(tab, change), "Date", "2026.11.26")).toBe(true);
  expect(shown().tabs[0]?.picture).toBe(atStart);
});

test("a result goes to Rust, and the tab takes the picture of the answer", async () => {
  const { change, shown } = tabState({
    tabs: [{ game: 7, picture, bottomSide: "white", gameData: "closed" }],
    page: "Home",
    shownTab: 7,
  });
  const won = { ...picture, result: "whiteWin" } as GamePicture;
  vi.mocked(ask).mockResolvedValueOnce({ type: "SetResult", picture: won });

  await gameOf({ game: 7, picture }, change).edit({
    type: "SetResult",
    result: "whiteWin",
  });

  expect(vi.mocked(ask).mock.calls).toEqual([
    [{ type: "SetResult", game: 7, result: "whiteWin" }],
  ]);
  expect(shown().tabs[0]?.picture).toBe(won);
});

test("all shapes of the board go to Rust, and the tab takes the picture of the answer", async () => {
  const { change, shown } = tabState({
    tabs: [
      { game: 7, picture, bottomSide: "white", gameData: "closed" },
      { game: 8, picture, bottomSide: "white", gameData: "closed" },
    ],
    page: "Home",
    shownTab: 7,
  });
  const squares = [{ color: "green", square: "d4" }] as const;
  const arrows = [{ color: "red", from: "d1", to: "h5" }] as const;
  const withShapes = { ...picture, squares, arrows } as unknown as GamePicture;
  vi.mocked(ask).mockResolvedValueOnce({
    type: "SetShapes",
    picture: withShapes,
  });

  await gameOf({ game: 7, picture }, change).edit({
    type: "SetShapes",
    squares: [...squares],
    arrows: [...arrows],
  });

  expect(vi.mocked(ask).mock.calls).toEqual([
    [{ type: "SetShapes", game: 7, squares, arrows }],
  ]);
  expect(shown().tabs).toEqual([
    { game: 7, picture: withShapes, bottomSide: "white", gameData: "closed" },
    { game: 8, picture, bottomSide: "white", gameData: "closed" },
  ]);

  vi.mocked(ask).mockResolvedValueOnce({ type: "SetShapes", picture: null });
  await gameOf({ game: 9, picture }, change).edit({
    type: "SetShapes",
    squares: [],
    arrows: [],
  });
  expect(shown().tabs[0]?.picture).toBe(withShapes);
});

test.each([
  "Undo",
  "Redo",
  "PromoteVariation",
  "DeleteVariation",
  "DeleteRest",
] as const)(
  "the tool %s goes to Rust, and its tab takes the picture of the answer",
  async (tool) => {
    const { change, shown } = tabState({
      tabs: [{ game: 7, picture, bottomSide: "white", gameData: "closed" }],
      page: "Home",
      shownTab: 7,
    });
    vi.mocked(ask).mockResolvedValueOnce({
      type: tool,
      picture: pictureAfterE4,
    });

    await gameOf({ game: 7, picture }, change).edit({ type: tool });

    expect(vi.mocked(ask).mock.calls).toEqual([[{ type: tool, game: 7 }]]);
    expect(shown().tabs).toEqual([
      {
        game: 7,
        picture: pictureAfterE4,
        bottomSide: "white",
        gameData: "closed",
      },
    ]);
  },
);

test("Ctrl+Z is the key of Undo", () => {
  expect(toolForKey({ key: "z", ctrlKey: true, shiftKey: false })).toBe("Undo");
});

test("Ctrl+Y and Ctrl+Shift+Z are the keys of Redo", () => {
  expect(toolForKey({ key: "y", ctrlKey: true, shiftKey: false })).toBe("Redo");
  expect(toolForKey({ key: "Z", ctrlKey: true, shiftKey: true })).toBe("Redo");
});

test("a key without Ctrl and another key with Ctrl are the key of no tool", () => {
  expect(
    toolForKey({ key: "z", ctrlKey: false, shiftKey: false }),
  ).toBeUndefined();
  expect(
    toolForKey({ key: "a", ctrlKey: true, shiftKey: false }),
  ).toBeUndefined();
  expect(
    toolForKey({ key: "Y", ctrlKey: true, shiftKey: true }),
  ).toBeUndefined();
});

test.each([
  { type: "SetComment", text: "Open game" },
  { type: "SetMoveSymbol", symbol: "!?" },
  { type: "SetMoveSymbol", symbol: null },
  { type: "SetPositionSymbol", symbol: "⩲" },
  { type: "SetPositionSymbol", symbol: null },
] as const)(
  "the annotation $type goes to Rust with its value, and its tab takes the picture of the answer",
  async (annotation) => {
    const { change, shown } = tabState({
      tabs: [{ game: 7, picture, bottomSide: "white", gameData: "closed" }],
      page: "Home",
      shownTab: 7,
    });
    vi.mocked(ask).mockResolvedValueOnce({
      type: annotation.type,
      picture: pictureAfterE4,
    });

    await gameOf({ game: 7, picture }, change).edit(annotation);

    expect(vi.mocked(ask).mock.calls).toEqual([[{ ...annotation, game: 7 }]]);
    expect(shown().tabs).toEqual([
      {
        game: 7,
        picture: pictureAfterE4,
        bottomSide: "white",
        gameData: "closed",
      },
    ]);
  },
);

test("a game opens in a tab, and a game that is open already gets no second tab", () => {
  const { change, shown } = tabState({
    tabs: [{ game: 3, picture, bottomSide: "black", gameData: "closed" }],
    page: "Files",
    shownTab: undefined,
  });

  change({ type: "openTab", game: 7, picture: pictureAfterE4 });

  expect(shown()).toEqual({
    tabs: [
      { game: 3, picture, bottomSide: "black", gameData: "closed" },
      {
        game: 7,
        picture: pictureAfterE4,
        bottomSide: "white",
        gameData: "closed",
      },
    ],
    page: "Files",
    shownTab: 7,
  });

  // Rust answers with the open game that exists.
  change({ type: "openTab", game: 3, picture });
  expect(shown()).toEqual({
    tabs: [
      { game: 3, picture, bottomSide: "black", gameData: "closed" },
      {
        game: 7,
        picture: pictureAfterE4,
        bottomSide: "white",
        gameData: "closed",
      },
    ],
    page: "Files",
    shownTab: 3,
  });
});

const inClub = { path: "/games/club.pgn", number: 2 };
const changedFromFile = {
  ...picture,
  file: inClub,
  unsaved: true,
} as GamePicture;
const savedInFile = { ...picture, file: inClub, unsaved: false } as GamePicture;
const changedWithoutFile = {
  ...picture,
  file: null,
  unsaved: true,
} as GamePicture;
const emptyWithoutFile = {
  ...picture,
  file: null,
  unsaved: false,
} as GamePicture;

function oneTab(ofTheTab: GamePicture) {
  const state = tabState({
    tabs: [
      { game: 7, picture: ofTheTab, bottomSide: "white", gameData: "closed" },
    ],
    page: "Home",
    shownTab: 7,
  });
  const tabNow = (game: number) =>
    state.shown().tabs.find((tab) => tab.game === game);
  return { ...state, tabNow };
}

test("a delayed engine edit cannot move the board back after navigation", () => {
  const start = { ...savedInFile, revision: 4, place: [] };
  const afterMove = { ...start, revision: 5, place: [0] };
  const { change, tabNow } = oneTab(start);
  change({ type: "drawPlace", game: 7, picture: afterMove });
  change({
    type: "drawPicture",
    game: 7,
    picture: { ...start, unsaved: true },
    from: start,
  });
  expect(tabNow(7)?.picture).toBe(afterMove);
});

test("renumbering a file keeps newer board edits and ignores a superseded row", () => {
  const { change, tabNow } = oneTab({ ...changedFromFile, place: [0, 0] });
  change({
    type: "updateGameFile",
    game: 7,
    previous: inClub,
    file: { path: "/games/club.pgn", number: 1 },
    unsaved: false,
  });
  change({
    type: "updateGameFile",
    game: 7,
    previous: inClub,
    file: null,
    unsaved: true,
  });
  expect(tabNow(7)?.picture.file).toEqual({
    path: "/games/club.pgn",
    number: 1,
  });
  expect(tabNow(7)?.picture.place).toEqual([0, 0]);
  expect(tabNow(7)?.picture.unsaved).toBe(true);
});

test("Save writes a game from a file back into its place", async () => {
  const { change, shown, tabNow } = oneTab(changedFromFile);
  vi.mocked(ask).mockResolvedValueOnce({
    type: "SaveGame",
    answer: { type: "Saved", picture: savedInFile },
  });

  expect(await save(7, "Save", "/games/other.pgn", tabNow, change)).toBe(true);

  expect(vi.mocked(ask).mock.calls).toEqual([[{ type: "SaveGame", game: 7 }]]);
  expect(shown().tabs).toEqual([
    { game: 7, picture: savedInFile, bottomSide: "white", gameData: "closed" },
  ]);
});

test.each(["Save", "SaveAsNewGame"] as const)(
  "%s of a new game asks for its data before adding it to the file of the page Files",
  async (tool) => {
    const { change, shown, tabNow } = oneTab(changedWithoutFile);
    expect(await save(7, tool, "/games/club.pgn", tabNow, change)).toBe(false);
    expect(shown().tabs[0]?.gameData).toBe("openToSave");
    expect(vi.mocked(ask)).not.toHaveBeenCalled();

    vi.mocked(ask).mockResolvedValueOnce({
      type: "SaveGameAs",
      answer: { type: "Saved", picture: savedInFile },
    });

    expect(
      await save(7, "ConfirmSave", "/games/club.pgn", tabNow, change),
    ).toBe(true);

    expect(vi.mocked(ask).mock.calls).toEqual([
      [{ type: "SaveGameAs", game: 7, path: "/games/club.pgn" }],
    ]);
    expect(shown().tabs[0]?.picture).toBe(savedInFile);
    expect(shown().tabs[0]?.gameData).toBe("closed");
  },
);

test("a refused first save keeps the form open to save and gives its reason", async () => {
  const { change, shown, tabNow } = oneTab(changedWithoutFile);
  await save(7, "Save", "/games/club.pgn", tabNow, change);
  vi.mocked(ask).mockResolvedValueOnce({
    type: "SaveGameAs",
    answer: { type: "Refusal", reason: "cannotWrite", system: null },
  });

  expect(await save(7, "ConfirmSave", "/games/club.pgn", tabNow, change)).toBe(
    false,
  );
  expect(shown().tabs).toEqual([
    {
      game: 7,
      picture: changedWithoutFile,
      bottomSide: "white",
      gameData: "openToSave",
      refusedSave: { type: "Refusal", reason: "cannotWrite", system: null },
    },
  ]);
});

test("a first save with a history warning closes the form and cannot append twice", async () => {
  const { change, shown, tabNow } = oneTab(changedWithoutFile);
  await save(7, "Save", "/games/club.pgn", tabNow, change);
  vi.mocked(ask).mockResolvedValueOnce({
    type: "SaveGameAs",
    answer: {
      type: "SavedWithWarning",
      picture: savedInFile,
      warning:
        "Game saved. Could not keep the earlier state in /history/club. The history folder is read-only.",
    },
  });

  expect(await save(7, "ConfirmSave", "/games/club.pgn", tabNow, change)).toBe(
    true,
  );
  expect(shown().tabs[0]?.picture.unsaved).toBe(false);
  expect(shown().tabs[0]?.gameData).toBe("closed");
  expect(shown().tabs[0]?.saveWarning).toBe(
    "Game saved. Could not keep the earlier state in /history/club. The history folder is read-only.",
  );
  expect(await save(7, "ConfirmSave", "/games/club.pgn", tabNow, change)).toBe(
    false,
  );
  expect(vi.mocked(ask)).toHaveBeenCalledTimes(1);
});

test("two confirmations waiting on the same field save only one copy", async () => {
  const { change, tabNow } = oneTab(changedWithoutFile);
  const confirm = () =>
    save(7, "ConfirmSave", "/games/club.pgn", tabNow, change);
  await save(7, "Save", "/games/club.pgn", tabNow, change);
  let pending: Promise<void> | undefined = Promise.resolve().then(() => {
    pending = undefined;
  });
  vi.mocked(answersOnTheirWay).mockImplementation(() => pending);
  vi.mocked(ask).mockImplementationOnce(async () => {
    pending = new Promise((resolve) => setTimeout(resolve)).then(() => {
      pending = undefined;
    });
    return {
      type: "SaveGameAs",
      answer: { type: "Saved", picture: savedInFile },
    };
  });

  expect(await Promise.all([confirm(), confirm()])).toEqual([true, false]);
  expect(vi.mocked(ask).mock.calls).toEqual([
    [{ type: "SaveGameAs", game: 7, path: "/games/club.pgn" }],
  ]);
});

test("a rejected tag blocks saving until the dialog matches the accepted data", async () => {
  const { change, tabNow } = oneTab({ ...changedWithoutFile, tags: [] });
  await save(7, "Save", "/games/club.pgn", tabNow, change);
  expect(
    await save(7, "ConfirmSave", "/games/club.pgn", tabNow, change, {
      Date: "abc",
    }),
  ).toBe(false);
  expect(ask).not.toHaveBeenCalled();
  expect(tabNow(7)?.gameData).toBe("openToSave");
  const corrected = {
    ...changedWithoutFile,
    tags: [{ name: "Date", value: "2026.12.16" }],
  };
  vi.mocked(answersOnTheirWay).mockReturnValueOnce(
    Promise.resolve().then(() =>
      change({ type: "drawPicture", game: 7, picture: corrected }),
    ),
  );
  vi.mocked(ask).mockResolvedValueOnce({
    type: "SaveGameAs",
    answer: { type: "Saved", picture: savedInFile },
  });
  expect(
    await save(7, "ConfirmSave", "/games/club.pgn", tabNow, change, {
      Date: "2026.12.16",
    }),
  ).toBe(true);
  expect(ask).toHaveBeenCalledTimes(1);
});

test("a confirmed database copy appends once, with the accepted revision and no PGN binding", async () => {
  const path = "/games/Mine.zobrist";
  const { change, tabNow } = oneTab({ ...changedFromFile, editRevision: 7 });
  await save(7, "SaveAsNewGame", undefined, tabNow, change);
  expect(ask).not.toHaveBeenCalled();
  const appended = {
    ...changedWithoutFile,
    database: path,
    canSaveCopy: true,
    unsaved: false,
  };
  vi.mocked(ask).mockResolvedValueOnce({
    type: "AppendDatabaseGame",
    answer: { type: "Saved", picture: appended },
  });
  const confirm = () => save(7, "ConfirmDatabase", path, tabNow, change);
  expect(await confirm()).toBe(true);
  expect(await confirm()).toBe(false);
  expect(vi.mocked(ask).mock.calls).toEqual([
    [{ type: "AppendDatabaseGame", game: 7, path, editRevision: 7 }],
  ]);
  expect(tabNow(7)?.picture).toBe(appended);
  expect(tabNow(7)?.gameData).toBe("closed");
});

test("Save as new game asks for a destination and writes only the chosen file", async () => {
  const { change, shown, tabNow } = oneTab(savedInFile);
  const asLastGame = {
    ...picture,
    file: { path: "/games/analysis.pgn", number: 3 },
    unsaved: false,
  } as GamePicture;
  vi.mocked(ask).mockResolvedValueOnce({
    type: "SaveGameAs",
    answer: { type: "Saved", picture: asLastGame },
  });

  expect(
    await save(7, "SaveAsNewGame", "/games/other.pgn", tabNow, change),
  ).toBe(false);
  expect(shown().tabs[0]?.gameData).toBe("openToSave");
  expect(ask).not.toHaveBeenCalled();
  expect(
    await save(7, "ConfirmSave", "/games/analysis.pgn", tabNow, change),
  ).toBe(true);

  expect(vi.mocked(ask).mock.calls).toEqual([
    [{ type: "SaveGameAs", game: 7, path: "/games/analysis.pgn" }],
  ]);
  expect(shown().tabs[0]?.picture).toBe(asLastGame);
});

test.each(["Save", "SaveAsNewGame"] as const)(
  "%s offers a destination without leaving the board and rejects non-PGN paths",
  async (tool) => {
    const { change, shown, tabNow } = oneTab(changedWithoutFile);

    expect(await save(7, tool, undefined, tabNow, change)).toBe(false);
    expect(
      await save(7, "ConfirmSave", "/games/archive.zobrist", tabNow, change),
    ).toBe(false);

    expect(vi.mocked(ask)).not.toHaveBeenCalled();
    expect(shown().tabs).toEqual([
      {
        game: 7,
        picture: changedWithoutFile,
        bottomSide: "white",
        gameData: "openToSave",
        refusedSave: { type: "Refusal", reason: "noFile", system: null },
      },
    ]);
  },
);

test.each(["Save", "SaveAsNewGame"] as const)(
  "%s can save an unedited collection game to a PGN",
  async (tool) => {
    const copy = { ...emptyWithoutFile, canSaveCopy: true };
    const { change, tabNow } = oneTab(copy);
    await save(7, tool, "/games/club.pgn", tabNow, change);
    expect(tabNow(7)?.gameData).toBe("openToSave");

    vi.mocked(ask).mockResolvedValueOnce({
      type: "SaveGameAs",
      answer: { type: "Saved", picture: savedInFile },
    });
    expect(
      await save(7, "ConfirmSave", "/games/club.pgn", tabNow, change),
    ).toBe(true);
    expect(ask).toHaveBeenCalledWith({
      type: "SaveGameAs",
      game: 7,
      path: "/games/club.pgn",
    });
  },
);

test("a game without changes is not saved, and an empty game is not saved as a new game", async () => {
  const fromFile = oneTab(savedInFile);
  await save(7, "Save", "/games/club.pgn", fromFile.tabNow, fromFile.change);

  const empty = oneTab(emptyWithoutFile);
  await save(7, "Save", "/games/club.pgn", empty.tabNow, empty.change);
  await save(7, "SaveAsNewGame", "/games/club.pgn", empty.tabNow, empty.change);

  const closed = oneTab(changedFromFile);
  await save(8, "Save", "/games/club.pgn", closed.tabNow, closed.change);

  expect(vi.mocked(ask)).not.toHaveBeenCalled();
  expect(empty.shown().tabs).toEqual([
    {
      game: 7,
      picture: emptyWithoutFile,
      bottomSide: "white",
      gameData: "closed",
    },
  ]);
});

test("a save takes the game as it is after the answers to the requests before it", async () => {
  const { change, shown, tabNow } = oneTab(savedInFile);
  // The change that the player made right before the save is drawn while the save waits.
  vi.mocked(answersOnTheirWay).mockReturnValueOnce(
    Promise.resolve().then(() =>
      change({ type: "drawPicture", game: 7, picture: changedFromFile }),
    ),
  );
  vi.mocked(ask).mockResolvedValueOnce({
    type: "SaveGame",
    answer: { type: "Saved", picture: savedInFile },
  });

  await save(7, "Save", undefined, tabNow, change);

  expect(vi.mocked(answersOnTheirWay).mock.calls).toEqual([[7], [7]]);
  expect(vi.mocked(ask).mock.calls).toEqual([[{ type: "SaveGame", game: 7 }]]);
  expect(shown().tabs[0]?.picture).toBe(savedInFile);
});

test("a refused save stays as a line until the game changes or a save works", async () => {
  const { change, shown, tabNow } = oneTab(changedFromFile);
  const refusal = {
    type: "Refusal",
    reason: "fileChanged",
    system: null,
  } as const;
  const refused = { type: "SaveGame", answer: refusal } as const;
  vi.mocked(ask).mockResolvedValueOnce(refused);

  expect(await save(7, "Save", undefined, tabNow, change)).toBe(false);

  expect(shown().tabs).toEqual([
    {
      game: 7,
      picture: changedFromFile,
      bottomSide: "white",
      gameData: "closed",
      refusedSave: refusal,
    },
  ]);

  // A walk through the game is no change of the game.
  vi.mocked(ask).mockResolvedValueOnce({
    type: "GoTo",
    picture: changedFromFile,
  });
  await gameOf({ game: 7, picture }, change).edit({ type: "GoTo", place: [0] });
  expect(shown().tabs[0]?.refusedSave).toEqual(refusal);

  vi.mocked(ask).mockResolvedValueOnce({
    type: "PlayMove",
    picture: changedFromFile,
  });
  await gameOf({ game: 7, picture }, change).edit({
    type: "PlayMove",
    from: "e2",
    to: "e4",
    promotion: null,
  });
  expect(shown().tabs[0]).not.toHaveProperty("refusedSave");

  vi.mocked(ask).mockResolvedValueOnce(refused);
  await save(7, "Save", undefined, tabNow, change);
  expect(shown().tabs[0]?.refusedSave).toEqual(refusal);

  vi.mocked(ask).mockResolvedValueOnce({
    type: "SaveGame",
    answer: { type: "Saved", picture: savedInFile },
  });
  await save(7, "Save", undefined, tabNow, change);
  expect(shown().tabs).toEqual([
    { game: 7, picture: savedInFile, bottomSide: "white", gameData: "closed" },
  ]);
  expect(shown().tabs[0]).not.toHaveProperty("refusedSave");
});

test("a save whose game is no longer open changes nothing", async () => {
  const { change, shown, tabNow } = oneTab(changedFromFile);
  vi.mocked(ask).mockResolvedValueOnce({ type: "SaveGame", answer: null });

  expect(await save(7, "Save", undefined, tabNow, change)).toBe(false);

  expect(shown().tabs).toEqual([
    {
      game: 7,
      picture: changedFromFile,
      bottomSide: "white",
      gameData: "closed",
    },
  ]);
});

test("the line of a refused save says what went wrong and what the system said", () => {
  expect(
    refusedSaveLine({ type: "Refusal", reason: "noFile", system: null }),
  ).toBe("Choose a PGN file to save this game.");
  expect(
    refusedSaveLine({ type: "Refusal", reason: "fileChanged", system: null }),
  ).toBe("The file changed since this game was opened. Save it as a new game.");
  expect(
    refusedSaveLine({
      type: "Refusal",
      reason: "cannotWrite",
      system: "Permission denied (os error 13)",
    }),
  ).toBe("The file cannot be written. Permission denied (os error 13)");
});

test("Ctrl+S is the key of Save", () => {
  expect(isSaveKey({ key: "s", ctrlKey: true, shiftKey: false })).toBe(true);
  expect(isSaveKey({ key: "S", ctrlKey: true, shiftKey: false })).toBe(true);
  expect(isSaveKey({ key: "s", ctrlKey: false, shiftKey: false })).toBe(false);
  expect(isSaveKey({ key: "S", ctrlKey: true, shiftKey: true })).toBe(false);
  expect(isSaveKey({ key: "z", ctrlKey: true, shiftKey: false })).toBe(false);
});

test("closing a board asks before discarding an unconfirmed inline comment", async () => {
  const saved = oneTab(savedInFile);
  await closeOrAsk(7, saved.tabNow, saved.change, () => true);
  expect(saved.shown().asksToClose).toBe(7);
  expect(ask).not.toHaveBeenCalled();
  saved.change({ type: "keepTab" });
  expect(saved.shown().tabs.map((tab) => tab.game)).toEqual([7]);
});

test("a tab without changes closes at once, and a tab with changes asks first", () => {
  const saved = oneTab(savedInFile);

  closeOrAsk(7, saved.tabNow, saved.change);

  expect(vi.mocked(answersOnTheirWay).mock.calls).toEqual([[7]]);
  expect(vi.mocked(ask).mock.calls).toEqual([[{ type: "CloseGame", game: 7 }]]);
  expect(saved.shown()).toEqual({
    tabs: [],
    page: "Home",
    shownTab: undefined,
  });

  const changed = oneTab(changedFromFile);

  closeOrAsk(7, changed.tabNow, changed.change);
  // A tab that is gone already has nothing to close and nothing to ask.
  closeOrAsk(8, changed.tabNow, changed.change);

  expect(vi.mocked(ask)).toHaveBeenCalledTimes(1);
  expect(changed.shown()).toEqual({
    tabs: [
      {
        game: 7,
        picture: changedFromFile,
        bottomSide: "white",
        gameData: "closed",
      },
    ],
    page: "Home",
    shownTab: 7,
    asksToClose: 7,
  });
});

test("a tab asks when a change of its game arrives while the close waits for it", async () => {
  const { change, shown, tabNow } = oneTab(savedInFile);
  // The change that the player made right before the click is drawn while the close waits.
  vi.mocked(answersOnTheirWay).mockReturnValueOnce(
    Promise.resolve().then(() =>
      change({ type: "drawPicture", game: 7, picture: changedFromFile }),
    ),
  );

  const closed = closeOrAsk(7, tabNow, change);

  expect(shown().tabs[0]?.picture).toBe(savedInFile);
  await closed;
  expect(vi.mocked(ask)).not.toHaveBeenCalled();
  expect(shown()).toEqual({
    tabs: [
      {
        game: 7,
        picture: changedFromFile,
        bottomSide: "white",
        gameData: "closed",
      },
    ],
    page: "Home",
    shownTab: 7,
    asksToClose: 7,
  });
});

test("a move queued by the board before closing a clean database game still asks", async () => {
  const { change, shown, tabNow } = oneTab({
    ...emptyWithoutFile,
    canSaveCopy: true,
  });
  setTimeout(
    () => change({ type: "drawPicture", game: 7, picture: changedWithoutFile }),
    1,
  );
  await closeOrAsk(7, tabNow, change);
  expect(ask).not.toHaveBeenCalled();
  expect(shown().asksToClose).toBe(7);
});

test.each(["drawPlace", "drawPicture"] as const)(
  "a late %s cannot mark an edited copy as clean",
  async (type) => {
    const initial = { ...emptyWithoutFile, canSaveCopy: true, editRevision: 0 };
    const { change, shown, tabNow } = oneTab(initial);
    change({
      type: "drawPicture",
      game: 7,
      picture: { ...initial, unsaved: true, editRevision: 1 },
    });
    change({ type, game: 7, picture: initial });
    await closeOrAsk(7, tabNow, change);
    expect(ask).not.toHaveBeenCalled();
    expect(shown().asksToClose).toBe(7);
    expect(tabNow(7)?.picture.editRevision).toBe(1);
  },
);

test("closing a clean copy waits for another edit sent during the first request", async () => {
  const { change, shown, tabNow } = oneTab({
    ...emptyWithoutFile,
    canSaveCopy: true,
  });
  vi.mocked(answersOnTheirWay)
    .mockReturnValueOnce(Promise.resolve())
    .mockImplementationOnce(() =>
      Promise.resolve().then(() =>
        change({ type: "drawPicture", game: 7, picture: changedWithoutFile }),
      ),
    );

  await closeOrAsk(7, tabNow, change);

  expect(ask).not.toHaveBeenCalled();
  expect(shown().asksToClose).toBe(7);
  expect(tabNow(7)?.picture).toBe(changedWithoutFile);
});

test("the question ends with Keep, with the close of its tab, and when its game has no changes any more", () => {
  const asking: Shown = {
    tabs: [
      {
        game: 7,
        picture: changedFromFile,
        bottomSide: "white",
        gameData: "closed",
      },
      {
        game: 8,
        picture: changedWithoutFile,
        bottomSide: "white",
        gameData: "closed",
      },
    ],
    page: "Home",
    shownTab: 7,
    asksToClose: 7,
  };

  expect(apply(asking, { type: "keepTab" })).not.toHaveProperty("asksToClose");
  expect(apply(asking, { type: "closeTab", game: 7 })).toEqual({
    tabs: [
      {
        game: 8,
        picture: changedWithoutFile,
        bottomSide: "white",
        gameData: "closed",
      },
    ],
    page: "Home",
    shownTab: 8,
  });
  expect(
    apply(asking, { type: "drawPicture", game: 7, picture: savedInFile }),
  ).not.toHaveProperty("asksToClose");

  // Another tab and a game that still has changes leave the question.
  expect(apply(asking, { type: "closeTab", game: 8 }).asksToClose).toBe(7);
  expect(
    apply(asking, { type: "drawPicture", game: 8, picture: emptyWithoutFile })
      .asksToClose,
  ).toBe(7);
  expect(
    apply(asking, { type: "drawPicture", game: 7, picture: changedFromFile })
      .asksToClose,
  ).toBe(7);
});

test("only a fresh board offers starting actions and replay leaves them hidden", async () => {
  const { change, shown } = tabState({
    tabs: [],
    shownTab: undefined,
    page: "Home",
  });
  const empty = {
    ...picture,
    notation: [],
    tags: [],
    file: null,
    unsaved: false,
  };
  vi.mocked(ask).mockResolvedValueOnce({
    type: "NewGame",
    game: 1,
    picture: empty,
  });
  await openTab(change);
  change({
    type: "openTab",
    game: 2,
    picture: { ...empty, canSaveCopy: true },
  });
  change({
    type: "openTab",
    game: 3,
    picture: { ...empty, file: { path: "a.pgn", number: 1 } },
  });
  change({ type: "showTab", game: 1 });
  change({ type: "drawPicture", game: 1, picture: empty });
  expect(shown().tabs.map((t) => !!t.fresh)).toEqual([true, false, false]);
  change({
    type: "drawPicture",
    game: 1,
    picture: { ...empty, unsaved: true, notation: [{} as NotationMove] },
  });
  change({ type: "drawPlace", game: 1, picture: empty });
  expect(shown().tabs[0]?.fresh).toBeFalsy();
});

test("undoing the first move restores the starting actions and redo hides them again", async () => {
  const { change, shown } = tabState({
    tabs: [],
    shownTab: undefined,
    page: "Home",
  });
  const empty = {
    ...picture,
    notation: [],
    file: null,
    unsaved: false,
    canUndo: false,
  };
  const moved = {
    ...pictureAfterE4,
    notation: [{ text: "e4" } as NotationMove],
    unsaved: true,
    canUndo: true,
  };
  vi.mocked(ask).mockResolvedValueOnce({
    type: "NewGame",
    game: 1,
    picture: empty,
  });
  await openTab(change);
  change({ type: "drawPicture", game: 1, picture: moved });
  change({
    type: "drawPlace",
    game: 1,
    picture: { ...moved, fen: empty.fen, place: [] },
  });
  expect(shown().tabs[0]?.fresh).toBeFalsy();
  change({
    type: "drawPicture",
    game: 1,
    picture: { ...empty, canRedo: true },
  });
  expect(shown().tabs[0]?.fresh).toBe(true);
  change({ type: "drawPicture", game: 1, picture: moved });
  expect(shown().tabs[0]?.fresh).toBeFalsy();
});

test("a position takes a free board but leaves a running game in its own tab", async () => {
  const { change, shown } = tabState({
    tabs: [],
    shownTab: undefined,
    page: "Home",
  });
  const fen = "4k3/4p3/8/8/8/8/8/4K3 b - - 0 12";
  const setup = { ...picture, fen, turn: "black" as const };
  vi.mocked(ask).mockResolvedValueOnce({ type: "NewGame", game: 1, picture });
  await openTab(change);
  const now = () => shown().tabs[0];
  vi.mocked(ask).mockResolvedValueOnce({
    type: "SetStartPosition",
    change: { refused: false, picture: setup },
  });
  await applyPosition(1, fen, now, change);
  expect(shown().tabs.map((t) => [t.game, t.picture.turn, !!t.fresh])).toEqual([
    [1, "black", false],
  ]);
  vi.mocked(ask)
    .mockResolvedValueOnce({ type: "NewGame", game: 2, picture })
    .mockResolvedValueOnce({
      type: "SetStartPosition",
      change: { refused: false, picture: pictureAfterE4 },
    });
  await applyPosition(1, pictureAfterE4.fen, now, change);
  expect(shown().tabs.map((t) => [t.game, t.picture.fen])).toEqual([
    [1, fen],
    [2, pictureAfterE4.fen],
  ]);
});

test("recent games distinguish rows, move a reopened game to the front and follow deletion", () => {
  const { change, shown } = tabState({
    tabs: [],
    shownTab: undefined,
    page: "Home",
  });
  for (const number of [1, 2, 3, 4, 2])
    change({
      type: "openTab",
      game: number,
      picture: { ...picture, tags: [], file: { path: "club.pgn", number } },
    });
  const rows = () => shown().recentGames?.map((item) => item.target.number);
  expect(rows()).toEqual([2, 4, 3]);
  change({ type: "closeTab", game: 4 });
  change({ type: "deletedGame", path: "club.pgn", number: 2 });
  expect(rows()).toEqual([3, 2]);
});

test.each([
  "1/2-1/2",
  '[FEN "4k3/4p3/8/8/8/8/8/4K3 b - - 0 12"]\n\n12... e5 *',
])("the combined field sends %s to the PGN reader", async (text) => {
  const { change, shown } = tabState({
    tabs: [],
    shownTab: undefined,
    page: "Home",
  });
  change({ type: "openTab", game: 1, picture, fresh: true });
  change({
    type: "setPanel",
    game: 1,
    panel: { type: "paste", combined: true, text },
  });
  const [tab] = shown().tabs;
  if (!tab) throw new Error("Missing board");
  const submit = openButton(
    PositionPanel({ tab, now: () => tab, change, onEditSetup: vi.fn() }),
  );
  if (!submit) throw new Error("Expected Open as new game");
  vi.mocked(ask).mockResolvedValueOnce({
    type: "OpenPgnText",
    opened: { game: 2, picture, problem: null },
  });
  await submit();
  expect(ask).toHaveBeenCalledWith({ type: "OpenPgnText", text });
  expect(shown().shownTab).toBe(2);
  expect(shown().tabs[1]?.fresh).toBeFalsy();
});

test("a failed PGN keeps the draft and discards the partial board", async () => {
  const text = "1. e4 e5 2. Ke3 *";
  const { change, shown } = tabState({
    tabs: [],
    shownTab: undefined,
    page: "Home",
  });
  change({ type: "openTab", game: 1, picture, fresh: true });
  change({
    type: "setPanel",
    game: 1,
    panel: { type: "paste", combined: true, text },
  });
  const [tab] = shown().tabs;
  if (!tab) throw new Error("Missing board");
  const submit = openButton(
    PositionPanel({ tab, now: () => tab, change, onEditSetup: vi.fn() }),
  );
  if (!submit) throw new Error("Expected Open as new game");
  vi.mocked(ask).mockResolvedValueOnce({
    type: "OpenPgnText",
    opened: { game: 2, picture, problem: "illegal move Ke3, 2 moves kept" },
  });
  await submit();
  expect(ask).toHaveBeenLastCalledWith({ type: "CloseGame", game: 2 });
  expect(shown().tabs[0]?.panel).toMatchObject({
    text,
    status: "refused",
    problem: "illegal move Ke3",
  });
  change({ type: "setPanel", game: 1, panel: undefined });
  expect(shown().tabs[0]?.pasteDraft).toBe(text);
});

test("a closed row follows deletion from the document even with a different canonical path", () => {
  const { change, shown } = tabState({
    tabs: [],
    shownTab: undefined,
    page: "Home",
  });
  change({
    type: "openTab",
    game: 3,
    fromDocument: "link.pgn",
    picture: { ...savedInFile, tags: [] },
  });
  change({ type: "closeTab", game: 3 });
  change({ type: "deletedGame", path: "link.pgn", number: 1 });
  expect(shown().recentGames?.[0]?.target.number).toBe(1);
});
test("recent games reuse unsaved boards but do not follow a Save as copy", async () => {
  const { change, shown } = tabState({
    tabs: [],
    shownTab: undefined,
    page: "Home",
  });
  change({ type: "openTab", game: 3, picture: { ...savedInFile, tags: [] } });
  const [recent] = shown().recentGames ?? [];
  if (!recent) throw new Error("Missing recent game");
  const now = (game: number) => shown().tabs.find((t) => t.game === game);
  change({
    type: "drawPicture",
    game: 3,
    picture: { ...changedFromFile, tags: [] },
  });
  change({ type: "openTab", game: 4, picture, fresh: true });
  await reopenRecent(recent, 4, now, change);
  expect(shown().shownTab).toBe(3);
  expect(ask).not.toHaveBeenCalled();
  change({
    type: "drawPicture",
    game: 3,
    picture: { ...savedInFile, tags: [], file: { ...inClub, number: 8 } },
  });
  change({ type: "showTab", game: 4 });
  vi.mocked(ask).mockResolvedValueOnce({
    type: "OpenGame",
    answer: { type: "Game", game: 5, picture: { ...savedInFile, tags: [] } },
  });
  await reopenRecent(recent, 4, now, change);
  expect(ask).toHaveBeenCalledWith({
    type: "OpenGame",
    path: "/games/club.pgn",
    number: 2,
  });
  expect(shown().shownTab).toBe(5);
});
