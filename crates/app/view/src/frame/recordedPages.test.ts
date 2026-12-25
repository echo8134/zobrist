import { expect, test, vi } from "vitest";
import { apply, type Change, type Shown } from "../board/tabs";
import type { GamePicture } from "../generated/GamePicture";
import { openedPage } from "./recordedPages";

vi.mock("../ipc", () => ({ ask: vi.fn(), answersOnTheirWay: vi.fn() }));
vi.mock("../components/list", () => ({ components: [] }));

const picture = { fen: "start" } as GamePicture;

function opened(changes: readonly Change[]) {
  let shown: Shown = { tabs: [], shownTab: undefined, page: "Home" };
  return changes.map((change) => {
    const before = shown;
    shown = apply(before, change);
    return openedPage(change, before, shown);
  });
}

test("each page that the player opens is told once, and Feedback and Administration never", () => {
  expect(
    opened([
      { type: "showPage", page: "Tactics" },
      { type: "showPage", page: "Settings" },
      { type: "showPage", page: "Settings" },
      { type: "showPage", page: "User" },
      { type: "showPage", page: "Feedback" },
      { type: "showPage", page: "Administration" as "User" },
      { type: "showPage", page: "Home" },
    ]),
  ).toEqual([
    "tactics",
    "settings",
    undefined,
    "user",
    undefined,
    undefined,
    "files",
  ]);
});

test("a page that shows without a choice of the player is not told", () => {
  expect(
    opened([
      {
        type: "RestoreBoards",
        boards: [],
        selected: null,
        link: null,
        warning: null,
      } as unknown as Change,
      { type: "openPage", page: "Settings" },
      { type: "openTab", game: 1, picture },
      { type: "closeTab", game: 1 },
    ]),
  ).toEqual([undefined, undefined, undefined, undefined]);
});

test("going from one pane of a split window to the other opens no page", () => {
  expect(
    opened([
      { type: "showPage", page: "Settings" },
      { type: "openTab", game: 1, picture },
      { type: "placePage", page: "Tactics", side: 1 },
      { type: "showTab", game: 1 },
      { type: "showPageTab", id: 2 },
      { type: "showPageTab", id: 1 },
    ]),
  ).toEqual([
    "settings",
    undefined,
    "tactics",
    undefined,
    undefined,
    "settings",
  ]);
});
