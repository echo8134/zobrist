import type { Component } from "../component";
import { watchDrafts } from "../web/drafts";
import { administration, user } from "../web/pages";
import { comments } from "./comments";
import { notation } from "./notation";

/**
 * The components of the web app, in the order of the list of the desktop app. The build of the
 * web app puts this list in the place of `list.ts`, so a component without an answer in the
 * browser shows nowhere.
 */
export const components = [
  watchDrafts(notation),
  comments,
  user,
  administration,
] as const satisfies readonly Component[];
