import { Cpu } from "lucide-react";
import type { Component } from "../../component";
import { EngineAnalysis } from "./EngineAnalysis";
import { chosenEngines, EnginesPage, EngineTools } from "./EnginesPage";
import { LiveAnalysis } from "./LiveAnalysis";

export const engines = {
  name: "Engines",
  beside: {
    keepAlive: true,
    analysisTools: EngineTools,
    liveAnalysis: LiveAnalysis,
    view: ({ game, focused }) => (
      <EngineAnalysis
        game={game.id}
        origin={game.picture}
        draw={game.draw}
        inCheck={game.picture.inCheck}
        focused={focused}
      />
    ),
    saveSelection: (face) => chosenEngines.get(face),
    restoreSelection: (face, saved) => {
      if (typeof saved === "string") chosenEngines.set(face, saved);
    },
    tile: {
      name: "Engine",
      limit: Number.POSITIVE_INFINITY,
      minimum: { width: 270, height: 124 },
      zone: "Board",
    },
  },
  page: { icon: Cpu, view: ({ active }) => <EnginesPage active={active} /> },
} as const satisfies Component;
