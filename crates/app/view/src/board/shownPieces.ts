import { type Placement, placeOf } from "./placement";
import type { Piece } from "./positionSetup";

/** A piece on the screen. It keeps its number, and so its element, while it moves over the board. */
export type ShownPiece = {
  id: number;
  piece: Piece;
  square: string;
  /** How it came to its square with the last change, or nothing when it did not move. */
  came?: "gliding" | "dropped" | undefined;
};

export type ShownPosition = {
  placement: Placement;
  pieces: readonly ShownPiece[];
  /** Pieces that the last change took away. They fade out. */
  leaving: readonly ShownPiece[];
  /** The number for the next new piece. */
  next: number;
};

export function showPlacement(placement: Placement): ShownPosition {
  const pieces = [...placement].map(([square, piece], id) => ({
    id,
    piece,
    square,
  }));
  return { placement, pieces, leaving: [], next: pieces.length };
}

const same = (one: Piece | undefined, other: Piece) =>
  one?.color === other.color && one.role === other.role;

function distance(from: string, to: string) {
  const one = placeOf(from, "white");
  const other = placeOf(to, "white");
  return Math.hypot(one.column - other.column, one.row - other.row);
}

/**
 * Follows the pieces to the next placement. A piece whose square is empty there goes to the nearest
 * new square of a piece of its kind. `dropped` names the piece that the player already carried to
 * its square, so that it does not glide there again.
 */
export function followPieces(
  shown: ShownPosition,
  placement: Placement,
  dropped?: number,
): ShownPosition {
  const { placement: before, pieces } = shown;
  let { next } = shown;
  const open = new Map(
    [...placement].filter(
      ([square, piece]) => !same(before.get(square), piece),
    ),
  );
  // The answer to a move brings the position that the board shows already.
  if (!open.size && placement.size === before.size)
    return { ...shown, placement };
  const leaving: ShownPiece[] = [];
  const followed: ShownPiece[] = [];
  // The piece in the hand of the player chooses first.
  const order = pieces.toSorted(
    (a, b) => Number(b.id === dropped) - Number(a.id === dropped),
  );
  for (const { id, piece, square } of order) {
    if (same(placement.get(square), piece)) {
      followed.push({ id, piece, square });
      continue;
    }
    const [target] = [...open]
      .filter(([, other]) => same(other, piece))
      .map(([to]) => to)
      .sort((a, b) => distance(square, a) - distance(square, b));
    if (target === undefined) {
      leaving.push({ id, piece, square });
      continue;
    }
    open.delete(target);
    followed.push({
      id,
      piece,
      square: target,
      came: id === dropped ? "dropped" : "gliding",
    });
  }
  for (const [square, piece] of open)
    followed.push({ id: next++, piece, square });
  // An element that changes its place in the page would lose its glide.
  followed.sort((a, b) => a.id - b.id);
  return { placement, pieces: followed, leaving, next };
}
