import { Cpu } from "lucide-react";
import type { Component } from "../../component";
import { EngineAnalysis } from "./EngineAnalysis";
import { EnginesPage } from "./EnginesPage";

export const engines = {
  name: "Engines",
  beside: {
    keepAlive: true,
    view: ({ game }) => (
      <EngineAnalysis game={game.id} origin={game.picture} draw={game.draw} />
    ),
  },
  page: { icon: Cpu, view: () => <EnginesPage /> },
} as const satisfies Component;
