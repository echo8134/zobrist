import type { Component } from "../../component";
import { Tablebase } from "./Tablebase";

export const tablebase = {
  name: "Endgame tablebase",
  beside: {
    view: ({ game }) => (
      <Tablebase
        key={game.picture.revision}
        game={game.id}
        picture={game.picture}
      />
    ),
  },
} as const satisfies Component;
