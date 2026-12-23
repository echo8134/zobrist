import type { Component } from "../../component";
import { hasDraft, NotationFace } from "../../controls/Notation";

export const notation = {
  name: "Notation",
  beside: {
    view: NotationFace,
    hasDraft,
    tile: {
      name: "Notation",
      limit: 1,
      minimum: { width: 230, height: 170 },
      zone: "Notation",
    },
  },
} as const satisfies Component;
