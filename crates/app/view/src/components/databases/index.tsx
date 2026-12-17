import { Database } from "lucide-react";
import type { Component } from "../../component";
import { DatabasePane, DatabaseTools } from "./DatabasePane";
import {
  convertPgn,
  DatabaseDocument,
  DatabasesPage,
  databaseWritten,
} from "./DatabasesPage";
import { positionSearch } from "./positionSearch";

export const databases = {
  name: "Databases",
  beside: {
    view: DatabasePane,
    databaseTools: DatabaseTools,
    copySelection: (source, target) => {
      const current = positionSearch(source);
      const next = positionSearch(target);
      next.compare(current.comparing());
      next.select(current.selected());
      next.setRanges(current.ranges());
    },
    startComparison: (target) => {
      const view = positionSearch(target);
      if (!view.comparing()) view.compare([]);
    },
    tile: {
      name: "Database",
      limit: Number.POSITIVE_INFINITY,
      minimum: { width: 270, height: 150 },
      zone: "Notation",
    },
  },
  page: {
    icon: Database,
    view: ({ app, documentPath, active, fileFilter, onFileFilterChange }) =>
      documentPath ? (
        <DatabaseDocument path={documentPath} app={app} />
      ) : (
        <DatabasesPage
          app={app}
          active={active ?? true}
          search={fileFilter ?? ""}
          onSearch={onFileFilterChange}
        />
      ),
  },
  hears: {
    convertPgn: ({ path }, app) => convertPgn(path, app),
    databaseWritten: ({ path }) => databaseWritten(path),
  },
} as const satisfies Component;
