import { UserRoundCheck } from "lucide-react";
import type { Component } from "../../component";
import { MyGamesPage } from "./MyGamesPage";

export const myGames = {
  name: "My games",
  page: {
    icon: UserRoundCheck,
    view: ({ app, active }) => (
      <MyGamesPage app={app} active={active ?? true} />
    ),
  },
} as const satisfies Component;
