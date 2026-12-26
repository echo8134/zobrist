import { Calendar } from "lucide-react";
import type { Component } from "../../component";
import { BroadcastDocument } from "./BroadcastDocument";
import { EventsPage } from "./EventsPage";
import { EventsToday, LiveGame } from "./LiveGame";

export const events = {
  name: "Events",
  page: {
    icon: Calendar,
    view: ({ app, documentPath, visible = true, selectBeforeOpen = false }) =>
      documentPath ? (
        <BroadcastDocument
          id={documentPath}
          app={app}
          visible={visible}
          selectBeforeOpen={selectBeforeOpen}
        />
      ) : (
        <EventsPage app={app} active={visible} />
      ),
  },
  today: EventsToday,
  startGame: LiveGame,
} as const satisfies Component;
