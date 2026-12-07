import { expect, test } from "vitest";
import { placed, startLayout } from "./layout";

const names = (faces: readonly { name: string }[]) =>
  faces.map(({ name }) => name);

test("the start layout puts the tablebase at the end of the column after the comments", () => {
  const column = placed(startLayout);

  expect(names(column)).toEqual([
    "Notation",
    "Engines",
    "Comments",
    "Endgame tablebase",
  ]);
});

test("a face that the layout does not name goes to the end of the column", () => {
  const column = placed(["Comments"]);

  expect(names(column)).toEqual([
    "Comments",
    "Notation",
    "Engines",
    "Endgame tablebase",
  ]);
});
