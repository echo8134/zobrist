import type { Face, Faces } from "../board/BoardPage";
import type { Component } from "../component";
import { type BesideName, components } from "../components/list";

/** Component names in column order. Only the frame reads it. */
export type Layout = readonly BesideName[];

export const startLayout: Layout = [
  "Notation",
  "Engines",
  "Comments",
  "Endgame tablebase",
];

const listedComponents: readonly Component[] = components;

/** A face that the layout does not name goes to the end of the column. */
export function placed(layout: Layout): Faces {
  const unplaced = new Map(
    listedComponents.flatMap(({ name, beside }): [string, Face][] =>
      beside === undefined ? [] : [[name, { name, beside }]],
    ),
  );
  const column = layout.flatMap((name) => {
    const face = unplaced.get(name);
    unplaced.delete(name);
    return face === undefined ? [] : [face];
  });
  return [...column, ...unplaced.values()];
}
