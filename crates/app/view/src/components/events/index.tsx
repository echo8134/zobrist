import { Calendar } from "lucide-react";
import type { Component } from "../../component";
import { BroadcastDocument } from "./BroadcastDocument";
import { EventsPage } from "./EventsPage";
import { EventsToday, LiveGame } from "./LiveGame";

export const events = {
  name: "Events",
  page: {
    icon: Calendar,
    view: ({ app, documentPath, active = true, selectBeforeOpen = false }) =>
      documentPath ? (
        <BroadcastDocument
          id={documentPath}
          app={app}
          active={active}
          selectBeforeOpen={selectBeforeOpen}
        />
      ) : (
        <EventsPage app={app} active={active} />
      ),
  },
  today: EventsToday,
  startGame: LiveGame,
} as const satisfies Component;
