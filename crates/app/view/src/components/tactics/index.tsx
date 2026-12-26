import { Puzzle } from "lucide-react";
import type { Component } from "../../component";
import { syncTraining } from "../../controls/trainingResults";
import { forgetMistakes, MistakesToday } from "./MistakesToday";
import { TacticsPage } from "./TacticsPage";

export const tactics = {
  name: "Tactics",
  page: {
    icon: Puzzle,
    view: ({ app, active }) => (
      <TacticsPage app={app} active={active ?? true} />
    ),
  },
  today: MistakesToday,
  hears: {
    databaseWritten: ({ path }) => forgetMistakes(path),
    zobristAccountChanged: () => void syncTraining(),
  },
} as const satisfies Component;
