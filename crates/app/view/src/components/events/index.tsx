import { Calendar } from "lucide-react";
import type { Component } from "../../component";
import { EventsPage } from "./EventsPage";

export const events = {
  name: "Events",
  page: { icon: Calendar, view: EventsPage },
} as const satisfies Component;
