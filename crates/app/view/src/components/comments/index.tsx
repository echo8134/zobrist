import type { Component } from "../../component";
import { AnnotationPanel } from "./AnnotationPanel";

export const comments = {
  name: "Comments",
  beside: {
    view: ({ game }) => (
      <AnnotationPanel
        picture={game.picture}
        onAnnotate={(annotation) => game.edit(annotation)}
      />
    ),
  },
} as const satisfies Component;
