import { type BesideName, components } from "../components/list";

/** Component names in column order. Only the frame reads it. */
export type Layout = readonly BesideName[];
export type PaneName = Exclude<BesideName, "Notation">;

export const startLayout: Layout = [
  "Notation",
  "Engines",
  "Comments",
  "Endgame tablebase",
  "Databases",
];

/** A face that the layout does not name goes to the end of the column. */
export function placed(layout: Layout) {
  const unplaced = new Map(
    components.flatMap((component) =>
      "beside" in component ? [[component.name, component] as const] : [],
    ),
  );
  const column = layout.flatMap((name) => {
    const face = unplaced.get(name);
    unplaced.delete(name);
    return face === undefined ? [] : [face];
  });
  return [...column, ...unplaced.values()];
}
