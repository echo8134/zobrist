import { Puzzle } from "lucide-react";
import type { Component } from "../../component";
import { TacticsPage } from "./TacticsPage";

export const tactics = {
  name: "Tactics",
  page: {
    icon: Puzzle,
    view: ({ app, active }) => (
      <TacticsPage app={app} active={active ?? true} />
    ),
  },
} as const satisfies Component;
