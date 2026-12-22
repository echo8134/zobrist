import { Database } from "lucide-react";
import type { Component } from "../../component";
import { DatabasePane } from "./DatabasePane";
import { DatabasesPage } from "./DatabasesPage";

export const databases = {
  name: "Databases",
  beside: {
    view: ({ game }) => <DatabasePane game={game} />,
    tile: {
      name: "Database",
      limit: Number.POSITIVE_INFINITY,
      minimum: { width: 270, height: 150 },
      zone: "Notation",
    },
  },
  page: {
    icon: Database,
    view: ({ app }) => <DatabasesPage onOpened={app.openOnBoard} />,
  },
} as const satisfies Component;
