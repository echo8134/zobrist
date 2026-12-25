import { expect, test } from "vitest";
import { type Program, tourFor } from "../controls/tour";
import { steps } from "./tourSteps";

const titles = (...known: Program[]) =>
  tourFor(steps, known).map(({ title }) => title);
const puzzles = "Train with puzzles";
const forEveryone = [
  "An engine in your browser",
  "Games with this position",
  "Arrange the page your way",
  "Save when you are ready",
  "Take the tour again",
];

test("the tour of the web app leaves out what the web app does not have", () => {
  expect(titles()).toEqual([
    "Files is where you start",
    "The other pages",
    puzzles,
    "Play through a game",
    "Moves, variations and comments",
    ...forEveryone,
  ]);
  expect(titles("Lichess studies")).toEqual([
    "Bring your Lichess studies",
    puzzles,
    ...forEveryone,
  ]);
  expect(titles("ChessBase")).toEqual([
    "Games come in as PGN",
    puzzles,
    ...forEveryone,
  ]);
  expect(titles("Lichess studies", "ChessBase")).toEqual([
    "Bring your Lichess studies",
    "Games come in as PGN",
    puzzles,
    ...forEveryone,
  ]);
});
