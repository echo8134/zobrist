import type { Component } from "../component";
import { watchDrafts } from "../web/drafts";
import { comments } from "./comments";
import { notation } from "./notation";
import { tactics } from "./tactics";

/**
 * The components of the web app, in the order of the list of the desktop app. The build of the
 * web app puts this list in the place of `list.ts`, so a component without an answer in the
 * browser shows nowhere.
 */
export const components = [
  watchDrafts(notation),
  comments,
  // Its line for today is about mistakes in own databases, and the web app has none.
  { name: tactics.name, page: tactics.page },
] as const satisfies readonly Component[];
