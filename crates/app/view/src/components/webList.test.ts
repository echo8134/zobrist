import { expect, test, vi } from "vitest";
import {
  compareTiles,
  kinds,
  mayAdd,
  startTiling,
  type TileKind,
} from "../frame/tiles";

vi.mock("./list", () => import("./webList"));

test("the web app offers no tile of a component that it leaves out", () => {
  expect(Object.keys(kinds)).toEqual(["Board", "Notation", "Comments"]);
  const asked: TileKind[] = ["Comments", "Engine", "Database"];
  expect(asked.filter((kind) => mayAdd(startTiling, kind))).toEqual([
    "Comments",
  ]);
  expect(compareTiles(startTiling)).toBeUndefined();
});
