import { expect, test } from "vitest";
import { placed, startLayout } from "./layout";

const names = (faces: readonly { name: string }[]) =>
  faces.map(({ name }) => name);

test("the start layout puts Databases at the end of the column after the tablebase", () => {
  const column = placed(startLayout);

  expect(names(column)).toEqual([
    "Notation",
    "Engines",
    "Comments",
    "Endgame tablebase",
    "Databases",
  ]);
});

test("a face that the layout does not name goes to the end of the column", () => {
  const column = placed(["Comments"]);

  expect(names(column)).toEqual([
    "Comments",
    "Databases",
    "Notation",
    "Engines",
    "Endgame tablebase",
  ]);
});
