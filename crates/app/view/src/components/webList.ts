import type { Component } from "../component";
import { comments } from "./comments";
import { engines } from "./engines";
import { evaluation } from "./evaluation";
import { notation } from "./notation";

const { analysisTools, keepAlive, tile, view } = engines.beside;

/**
 * The components of the web app, in the order of the list of the desktop app. The build of the
 * web app puts this list in the place of `list.ts`, so a component without an answer in the
 * browser shows nowhere.
 */
export const components = [
  notation,
  // The web app has one engine, so there is no page to choose engines on.
  { name: engines.name, beside: { analysisTools, keepAlive, tile, view } },
  evaluation,
  comments,
] as const satisfies readonly Component[];
