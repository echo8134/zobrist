import type { Component } from "../../component";
import { AnnotationPanel } from "../../controls/AnnotationPanel";

export const comments = {
  name: "Comments",
  beside: {
    view: ({ game }) => (
      <AnnotationPanel
        picture={game.picture}
        onAnnotate={(annotation) => game.edit(annotation)}
      />
    ),
    tile: {
      name: "Comments",
      limit: 1,
      minimum: { width: 230, height: 120 },
      zone: "Notation",
    },
  },
} as const satisfies Component;
