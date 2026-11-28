import type { Component } from "../../component";
import { NotationFace } from "./Notation";

export const notation = {
  name: "Notation",
  beside: {
    view: ({ game }) => (
      <NotationFace
        picture={game.picture}
        onGoTo={(place) => game.edit({ type: "GoTo", place })}
      />
    ),
  },
} as const satisfies Component;
