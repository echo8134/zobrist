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
  tactics,
] as const satisfies readonly Component[];
