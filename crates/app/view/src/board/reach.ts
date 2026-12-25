import type { MoveSquares } from "../generated/MoveSquares";
import { type Placement, placeOf, squareAt } from "./placement";
import type { Move } from "./tabs";

type Step = readonly [columns: number, rows: number];

const straight: readonly Step[] = [
  [0, 1],
  [1, 0],
  [0, -1],
  [-1, 0],
];
const diagonal: readonly Step[] = [
  [1, 1],
  [1, -1],
  [-1, -1],
  [-1, 1],
];
const jumps: readonly Step[] = [
  [1, 2],
  [2, 1],
  [2, -1],
  [1, -2],
  [-1, -2],
  [-2, -1],
  [-2, 1],
  [-1, 2],
];

function beside(square: string, [columns, rows]: Step) {
  const { column, row } = placeOf(square, "white");
  return squareAt(column + columns, row + rows, "white");
}

/**
 * The squares that the piece on this square can go to, as far as the board alone tells. Rust
 * decides later whether a move leaves the king in check, and it knows the rights to castle.
 */
export function reachOf(
  placement: Placement,
  from: string,
  lastMove: MoveSquares | null,
): string[] {
  const piece = placement.get(from);
  if (!piece) return [];
  const { color, role } = piece;
  const free = (square: string) => !placement.has(square);
  const step = (by: Step) => beside(from, by);
  const allowed = (square: string | undefined): square is string =>
    square !== undefined && placement.get(square)?.color !== color;
  const slide = (steps: readonly Step[]) =>
    steps.flatMap((by) => {
      const squares: string[] = [];
      let square = step(by);
      while (square && free(square)) {
        squares.push(square);
        square = beside(square, by);
      }
      return square && allowed(square) ? [...squares, square] : squares;
    });
  const once = (steps: readonly Step[]) => steps.map(step).filter(allowed);

  switch (role) {
    case "rook":
      return slide(straight);
    case "bishop":
      return slide(diagonal);
    case "queen":
      return slide([...straight, ...diagonal]);
    case "knight":
      return once(jumps);
    case "king":
      return [
        ...once([...straight, ...diagonal]),
        ...castlings(placement, from),
      ];
    case "pawn": {
      const forward = color === "white" ? -1 : 1;
      const atHome = from.charAt(1) === (color === "white" ? "2" : "7");
      const ahead: string[] = [];
      for (const rows of atHome ? [1, 2] : [1]) {
        const square = step([0, rows * forward]);
        if (!square || !free(square)) break;
        ahead.push(square);
      }
      const passed = passedSquare(placement, lastMove);
      const takes = once([
        [-1, forward],
        [1, forward],
      ]).filter((square) => !free(square) || square === passed);
      return [...ahead, ...takes];
    }
  }
}

/** The square that a pawn has just passed with a step of two squares. */
function passedSquare(placement: Placement, lastMove: MoveSquares | null) {
  if (!lastMove) return undefined;
  const { from, to } = lastMove;
  const rows = placeOf(to, "white").row - placeOf(from, "white").row;
  if (placement.get(to)?.role !== "pawn" || Math.abs(rows) !== 2)
    return undefined;
  return beside(from, [0, rows / 2]);
}

/** The squares where the king castles to, when a rook of its side waits behind empty squares. */
function castlings(placement: Placement, from: string) {
  const king = placement.get(from);
  const rank = king?.color === "white" ? "1" : "8";
  if (from !== `e${rank}`) return [];
  return [
    { rook: "h", between: "fg", to: "g" },
    { rook: "a", between: "bcd", to: "c" },
  ]
    .filter(({ rook, between }) => {
      const corner = placement.get(rook + rank);
      return (
        corner?.role === "rook" &&
        corner.color === king?.color &&
        [...between].every((file) => !placement.has(file + rank))
      );
    })
    .map(({ to }) => to + rank);
}

/** Plays a move without asking whether it is legal, with the rook of a castling and a pawn taken in passing. */
export function playOn(
  placement: Placement,
  { from, to, promotion }: Move,
): Placement {
  const piece = placement.get(from);
  if (!piece) return placement;
  const played = new Map(placement);
  const start = placeOf(from, "white");
  const end = placeOf(to, "white");
  const columns = end.column - start.column;
  if (piece.role === "king" && Math.abs(columns) === 2) {
    const rank = from.charAt(1);
    const corner = (columns > 0 ? "h" : "a") + rank;
    const rook = placement.get(corner);
    if (rook) {
      played.delete(corner);
      played.set((columns > 0 ? "f" : "d") + rank, rook);
    }
  }
  if (piece.role === "pawn" && columns !== 0 && !placement.has(to))
    played.delete(to.charAt(0) + from.charAt(1));
  played.delete(from);
  played.set(to, promotion ? { ...piece, role: promotion } : piece);
  return played;
}
