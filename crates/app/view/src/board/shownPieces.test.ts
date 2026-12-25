import { expect, test } from "vitest";
import { readPlacement } from "./placement";
import { followPieces, showPlacement } from "./shownPieces";

const follow = (from: string, to: string, dropped?: number) => {
  const { pieces, leaving } = followPieces(
    showPlacement(readPlacement(from)),
    readPlacement(to),
    dropped,
  );
  const told = pieces.map(({ id, square, came }) =>
    [id, square, came].filter((part) => part !== undefined).join(" "),
  );
  return {
    pieces: told,
    leaving: leaving.map(({ id, square }) => `${id} ${square}`),
  };
};

test("a moved piece keeps its element and the others stay where they are", () => {
  expect(follow("4k3/8/8/8/8/8/4P3/4K3", "4k3/8/8/8/4P3/8/8/4K3")).toEqual({
    pieces: ["0 e8", "1 e4 gliding", "2 e1"],
    leaving: [],
  });
});

test("a taken piece leaves while the other one glides to its square", () => {
  expect(follow("4k3/8/8/3p4/4P3/8/8/4K3", "4k3/8/8/3P4/8/8/8/4K3")).toEqual({
    pieces: ["0 e8", "2 d5 gliding", "3 e1"],
    leaving: ["1 d5"],
  });
});

test("castling moves king and rook, and each rook takes the nearer way", () => {
  expect(follow("8/8/8/8/8/8/8/R3K2R", "8/8/8/8/8/8/8/R4RK1")).toEqual({
    pieces: ["0 a1", "1 g1 gliding", "2 f1 gliding"],
    leaving: [],
  });
});

test("a piece that the player dropped does not glide, and it is the one that moved", () => {
  // Both knights reach d2. The one from f3 was in the hand of the player.
  expect(follow("8/8/8/8/8/5N2/8/1N6", "8/8/8/8/8/8/3N4/1N6", 0)).toEqual({
    pieces: ["0 d2 dropped", "1 b1"],
    leaving: [],
  });
});

test("a promoted pawn leaves and the new piece appears", () => {
  expect(follow("8/P7/8/8/8/8/8/8", "Q7/8/8/8/8/8/8/8")).toEqual({
    pieces: ["1 a8"],
    leaving: ["0 a7"],
  });
});

test("the same position once more leaves the pieces on their way", () => {
  const taken = "4k3/8/8/3P4/8/8/8/4K3";
  const moved = followPieces(
    showPlacement(readPlacement("4k3/8/8/3p4/4P3/8/8/4K3")),
    readPlacement(taken),
  );
  const { pieces, leaving } = followPieces(moved, readPlacement(taken));
  expect(pieces.map(({ square, came }) => [square, came])).toEqual([
    ["e8", undefined],
    ["d5", "gliding"],
    ["e1", undefined],
  ]);
  expect(leaving.map(({ square }) => square)).toEqual(["d5"]);
});
