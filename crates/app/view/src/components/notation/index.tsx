import type { Component } from "../../component";
import { NotationFace } from "./Notation";

export const notation = {
  name: "Notation",
  beside: {
    view: NotationFace,
  },
} as const satisfies Component;
