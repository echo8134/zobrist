import type { Grade } from "../generated/Grade";
import type { GradedMove } from "../generated/GradedMove";
import type { MoveSquares } from "../generated/MoveSquares";
import type { Side } from "../generated/Side";
import styles from "./SquareMarks.module.css";

const { marks: layer, square: cell, frame, repertoire: known } = styles;

export type SquareMark = {
  square: string;
  grade: Grade | undefined;
  repertoire: boolean;
};

/** What the board knows about the moves of its pieces. */
export type MoveMarks = {
  repertoire: MoveSquares[];
  graded: GradedMove[];
  /** Shows the grade of a repertoire move too. The player chose that move already. */
  rateRepertoire: boolean;
};

/** The repertoire squares of the piece under the pointer, or every marked square of a held one. */
export function marksOf(
  {
    held,
    pointed,
  }: { held?: string | undefined; pointed?: string | undefined },
  legalMoves: MoveSquares[],
  marks: MoveMarks | undefined,
) {
  const marked: SquareMark[] = [];
  const origin = held ?? pointed;
  const targets = new Set(
    legalMoves.filter(({ from }) => from === origin).map(({ to }) => to),
  );
  for (const square of targets) {
    const same = ({ from, to }: MoveSquares) =>
      from === origin && to === square;
    const repertoire = !!marks?.repertoire.some(same);
    const grade =
      !held || (repertoire && !marks?.rateRepertoire)
        ? undefined
        : marks?.graded.find(same)?.grade;
    if (grade || repertoire) marked.push({ square, grade, repertoire });
  }
  const everyMoveRated =
    marked.some(({ grade }) => grade) && marked.length === targets.size;
  return { marked, everyMoveRated };
}

/** Thin frames inside the squares of a board, which lies under them with the same size. */
export function SquareMarks({
  bottomSide,
  marks,
}: {
  bottomSide: Side;
  marks: SquareMark[];
}) {
  return (
    <div className={layer} aria-hidden="true">
      {marks.map(({ square, grade, repertoire }) => {
        const file = "abcdefgh".indexOf(square.charAt(0));
        const rank = Number(square.charAt(1)) - 1;
        const white = bottomSide === "white";
        return (
          <span
            key={square}
            className={cell}
            data-marked-square={square}
            style={{
              left: `${(white ? file : 7 - file) * 12.5}%`,
              top: `${(white ? 7 - rank : rank) * 12.5}%`,
            }}
          >
            {grade && (
              <span
                className={`${frame} ${styles[grade.toLowerCase()]}`}
                data-mark={grade.toLowerCase()}
              />
            )}
            {repertoire && (
              <span className={`${frame} ${known}`} data-mark="repertoire" />
            )}
          </span>
        );
      })}
    </div>
  );
}
