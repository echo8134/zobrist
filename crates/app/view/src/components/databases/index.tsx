import { Database } from "lucide-react";
import type { Component } from "../../component";
import { CloudCopies, CloudCopyOffer } from "./CloudCopies";
import { DatabasePane, DatabaseTools, RepertoireHints } from "./DatabasePane";
import {
  convertPgn,
  DatabaseDocument,
  DatabasesPage,
  databaseWritten,
  openDatabase,
  trainRepertoire,
} from "./DatabasesPage";
import { LichessStudies } from "./LichessStudies";
import { PgnImport } from "./PgnImport";
import {
  cloudAt,
  cloudSession,
  explorerAt,
  positionSearch,
} from "./positionSearch";
import { TrainingToday } from "./TrainingToday";

function localSelection(face: object) {
  const { comparing, selected } = positionSearch(face);
  const compared = comparing();
  const local = compared?.filter((path) => !explorerAt(path) && !cloudAt(path));
  return {
    compared: local?.length || compared?.length === 0 ? local : undefined,
    path: selected(),
  };
}

export const databases = {
  name: "Databases",
  beside: {
    view: DatabasePane,
    databaseTools: DatabaseTools,
    repertoireHints: RepertoireHints,
    copySelection: (source, target) => {
      const next = positionSearch(target);
      // A new board needs its own explicit permission to send a position.
      const { compared, path } = localSelection(source);
      next.compare(compared);
      next.select(path);
      next.setRanges(positionSearch(source).ranges());
    },
    saveSelection: localSelection,
    restoreSelection: (face, saved) => {
      if (typeof saved !== "object" || saved === null) return;
      const { compare, select } = positionSearch(face);
      if (
        "compared" in saved &&
        Array.isArray(saved.compared) &&
        saved.compared.every((path) => typeof path === "string")
      )
        compare(saved.compared);
      if ("path" in saved && typeof saved.path === "string") select(saved.path);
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
    view: ({ app, documentPath, active, selectBeforeOpen, ...options }) =>
      documentPath ? (
        <DatabaseDocument
          path={documentPath}
          app={app}
          selectBeforeOpen={!!selectBeforeOpen}
        />
      ) : (
        <DatabasesPage app={app} active={active ?? true} {...options} />
      ),
  },
  today: TrainingToday,
  imports: [
    { place: "Lichess", part: "Studies", view: LichessStudies },
    { place: "PGN file", part: "File", view: PgnImport },
    {
      place: "Zobrist databases",
      part: "Databases",
      view: CloudCopies,
      offer: CloudCopyOffer,
    },
  ],
  hears: {
    zobristAccountChanged: () => cloudSession.accountChanged(),
    trainRepertoire: (detail) => trainRepertoire(detail),
    convertPgn: ({ path }, app) => convertPgn(path, app),
    databaseWritten: ({ path }) => databaseWritten(path),
    openDatabase: (detail, app) => openDatabase(detail, app),
  },
} as const satisfies Component;
