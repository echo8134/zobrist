import { expect, test } from "vitest";
import { readPlacement } from "./placement";
import { playOn, reachOf } from "./reach";

const reach = (
  fen: string,
  from: string,
  lastMove: { from: string; to: string } | null = null,
) => reachOf(readPlacement(fen), from, lastMove).sort().join(" ");

test("a piece reaches the squares up to the next piece and takes only the other side", () => {
  const fen = "8/8/8/1p3P2/8/3Q4/8/3n4";
  expect(reach(fen, "d3")).toBe(
    "a3 b1 b3 b5 c2 c3 c4 d1 d2 d4 d5 d6 d7 d8 e2 e3 e4 f1 f3 g3 h3",
  );
  expect(reach(fen, "d1")).toBe("b2 c3 e3 f2");
  expect(reach(fen, "e4")).toBe("");
  expect(reach("8/8/8/8/8/1P6/8/N7", "a1")).toBe("c2");
});

test("a pawn steps ahead on free squares and takes to the side", () => {
  expect(reach("8/8/8/8/8/3p1P2/4P3/8", "e2")).toBe("d3 e3 e4");
  expect(reach("8/8/8/8/4p3/8/4P3/8", "e2")).toBe("e3");
  expect(reach("8/8/8/8/8/4p3/4P3/8", "e2")).toBe("");
  expect(reach("8/p7/8/8/8/8/8/8", "a7")).toBe("a5 a6");
  expect(reach("8/8/p7/8/8/8/8/8", "a6")).toBe("a5");
});

test("a pawn takes in passing only right after the step of two squares", () => {
  const fen = "8/8/8/3pP3/8/8/8/8";
  expect(reach(fen, "e5", { from: "d7", to: "d5" })).toBe("d6 e6");
  expect(reach(fen, "e5", { from: "d6", to: "d5" })).toBe("e6");
  expect(reach(fen, "e5")).toBe("e6");
});

test("a king reaches the castled squares when a rook of its side waits behind empty squares", () => {
  expect(reach("8/8/8/8/8/8/3PPP2/R3K2R", "e1")).toBe("c1 d1 f1 g1");
  expect(reach("8/8/8/8/8/8/3PPP2/RN2K1nR", "e1")).toBe("d1 f1");
  expect(reach("r3k3/3ppp2/8/8/8/8/8/8", "e8")).toBe("c8 d8 f8");
});

test("playing a move brings the rook of a castling and takes a passed pawn off", () => {
  const play = (fen: string, from: string, to: string) =>
    [...playOn(readPlacement(fen), { from, to, promotion: null })]
      .map(([square, { color, role }]) => `${square} ${color} ${role}`)
      .sort();
  expect(play("8/8/8/8/8/8/8/R3K3", "e1", "c1")).toEqual([
    "c1 white king",
    "d1 white rook",
  ]);
  expect(play("8/8/8/3pP3/8/8/8/8", "e5", "d6")).toEqual(["d6 white pawn"]);
  expect(play("8/8/3p4/4P3/8/8/8/8", "e5", "d6")).toEqual(["d6 white pawn"]);
  expect([
    ...playOn(readPlacement("8/P7/8/8/8/8/8/8"), {
      from: "a7",
      to: "a8",
      promotion: "knight",
    }),
  ]).toEqual([["a8", { color: "white", role: "knight" }]]);
});
