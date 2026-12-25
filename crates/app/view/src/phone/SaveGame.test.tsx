import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import type { Tab } from "../board/tabs";
import { SaveGame, saveMessage } from "./SaveGame";

vi.mock("../ipc", () => ({
  ask: vi.fn(() => new Promise(() => {})),
  answersOnTheirWay: vi.fn(),
  errorText: String,
}));

const databases = [
  { name: "Club.zobrist", path: "/x/Club.zobrist", games: 1 },
  { name: "Old.zobrist", path: "/x/Old.zobrist", games: null },
];
const page = (picture: object, tab: object = {}) =>
  renderToStaticMarkup(
    <SaveGame
      tab={
        {
          game: 1,
          ...tab,
          picture: { tags: [{ name: "White", value: "Ada" }], ...picture },
        } as unknown as Tab
      }
      tabNow={vi.fn()}
      change={vi.fn()}
      state={{ databases, load: async () => {} }}
      back={vi.fn()}
    />,
  );
const choices = (html: string) =>
  [...html.matchAll(/<button[^>]*?( disabled="")?>(?!<svg)(.*?)<\/button>/g)]
    .filter(([, off]) => off === undefined)
    .map(([, , label]) => label?.replace(/<[^>]+>/g, " ").trim());

test("a game with changes can go to each readable database", () => {
  const html = page({ unsaved: true });
  expect(choices(html)).toEqual(["Club  1 game"]);
  expect(html).toContain('value="Ada"');
});

test("a saved game waits for its next change", () => {
  const saved = { unsaved: false, canSaveCopy: true, databaseNumber: 1 };
  expect(choices(page(saved))).toEqual([]);
});

test("a refused save says why", () => {
  const refusedSave = {
    type: "Refusal",
    reason: "cannotWrite",
    system: "No space left on device",
  };
  expect(page({ unsaved: true }, { refusedSave })).toContain(
    "The file cannot be written. No space left on device",
  );
});

test("a save that the disk did not confirm says so", () => {
  const saveWarning = "Check the database before saving again.";
  expect(saveMessage({ saveWarning })).toBe(saveWarning);
  expect(saveMessage({})).toBeUndefined();
  expect(page({ unsaved: false }, { saveWarning })).toContain(saveWarning);
});
