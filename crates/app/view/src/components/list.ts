import type { Component } from "../component";
import { comments } from "./comments";
import { databases } from "./databases";
import { engines } from "./engines";
import { events } from "./events";
import { files } from "./files";
import { notation } from "./notation";
import { tablebase } from "./tablebase";
import { user } from "./user";

/** The one list of components. Its order is the order of the icon bar and of Home. */
export const components = [
  files,
  databases,
  events,
  notation,
  engines,
  comments,
  tablebase,
  user,
] as const satisfies readonly Component[];

type Listed = (typeof components)[number];
/** A component with a face beside the board. */
export type BesideName = Extract<Listed, { beside: object }>["name"];
/** A page of the frame, or the page of a component. */
export type PageName =
  | "Home"
  | "Tiles"
  | "Settings"
  | Extract<Listed, { page: object }>["name"];
