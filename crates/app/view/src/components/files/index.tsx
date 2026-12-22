import { Folder } from "lucide-react";
import type { Component } from "../../component";
import {
  FilesPage,
  fileOfThePage,
  gamesWritten,
  openListed,
  openPgn,
  openPgnPath,
  PgnDocument,
} from "./FilesPage";
import { RecentFiles } from "./RecentFiles";

export const files = {
  name: "Files",
  page: {
    icon: Folder,
    openPgn,
    view: (props) =>
      props.documentPath === undefined ? (
        <FilesPage {...props} />
      ) : (
        <PgnDocument {...props} documentPath={props.documentPath} />
      ),
  },
  home: ({ app }) => (
    <RecentFiles
      onOpen={(entry, background) => void openListed(entry, app, background)}
    />
  ),
  hears: {
    gamesWritten,
    pathsDropped: (dropped, app) => void openPgnPath(dropped, app),
  },
  saveTarget: fileOfThePage,
} as const satisfies Component;
