import { expect, test } from "vitest";
import { placed, startLayout } from "./layout";

const names = (faces: readonly { name: string }[]) =>
  faces.map(({ name }) => name);

test("the start layout puts the notation, the engine and the comments beside the board and the tablebase under it", () => {
  const { column, underTheBoard } = placed(startLayout);

  expect(names(column)).toEqual(["Notation", "Engines", "Comments"]);
  expect(names(underTheBoard)).toEqual(["Endgame tablebase"]);
});

test("a face that no place names goes to the end of the column", () => {
  const { column, underTheBoard } = placed({
    column: ["Comments"],
    underTheBoard: [],
  });

  expect(names(column)).toEqual([
    "Comments",
    "Notation",
    "Engines",
    "Endgame tablebase",
  ]);
  expect(names(underTheBoard)).toEqual([]);
});
