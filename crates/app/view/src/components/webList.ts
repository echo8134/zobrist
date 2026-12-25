import type { Component } from "../component";
import { watchDrafts } from "../web/drafts";
import { administration, user } from "../web/pages";
import { newAnalysisPath } from "../web/saving";
import { comments } from "./comments";
import { files } from "./files";
import { notation } from "./notation";

/**
 * The components of the web app, in the order of the list of the desktop app. The build of the
 * web app puts this list in the place of `list.ts`, so a component without an answer in the
 * browser shows nowhere.
 */
export const components = [
  // A file of the web app holds one analysis, so a new game never joins the file on the page.
  { ...files, saveTarget: () => newAnalysisPath },
  watchDrafts(notation),
  comments,
  user,
  administration,
] as const satisfies readonly Component[];
