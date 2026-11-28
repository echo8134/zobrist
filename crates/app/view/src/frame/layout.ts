import type { Face, Faces } from "../board/BoardPage";
import type { Component } from "../component";
import { type BesideName, components } from "../components/list";

/** Where the faces stand. Only the frame reads it. */
export type Layout = {
  column: readonly BesideName[];
  underTheBoard: readonly BesideName[];
};

export const startLayout: Layout = {
  column: ["Notation", "Engines", "Comments"],
  underTheBoard: ["Endgame tablebase"],
};

const listedComponents: readonly Component[] = components;

/** The faces of each place in order. A face that no place names goes to the end of the column. */
export function placed(layout: Layout): Faces {
  const unplaced = new Map(
    listedComponents.flatMap(({ name, beside }): [string, Face][] =>
      beside === undefined ? [] : [[name, { name, beside }]],
    ),
  );
  const take = (names: readonly BesideName[]) =>
    names.flatMap((name) => {
      const face = unplaced.get(name);
      unplaced.delete(name);
      return face === undefined ? [] : [face];
    });
  const column = take(layout.column);
  const underTheBoard = take(layout.underTheBoard);
  return { column: [...column, ...unplaced.values()], underTheBoard };
}
