import type { Component } from "../component";
import { watchDrafts } from "../web/drafts";
import { administration, user } from "../web/pages";
import { newAnalysisPath } from "../web/saving";
import { comments } from "./comments";
import { engines } from "./engines";
import { files } from "./files";
import { notation } from "./notation";

const { analysisTools, keepAlive, tile, view } = engines.beside;

/**
 * The components of the web app, in the order of the list of the desktop app. The build of the
 * web app puts this list in the place of `list.ts`, so a component without an answer in the
 * browser shows nowhere.
 */
export const components = [
  // A file of the web app holds one analysis, so a new game never joins the file on the page.
  { ...files, saveTarget: () => newAnalysisPath },
  watchDrafts(notation),
  // The web app has one engine, so there is no page to choose engines on.
  { name: engines.name, beside: { analysisTools, keepAlive, tile, view } },
  comments,
  user,
  administration,
] as const satisfies readonly Component[];
