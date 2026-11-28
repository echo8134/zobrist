import type { GamePicture } from "../../generated/GamePicture";
import type { MoveSymbol } from "../../generated/MoveSymbol";
import type { NotationMove } from "../../generated/NotationMove";
import styles from "./Notation.module.css";

const {
  notation,
  line,
  step,
  moveNumber,
  moveText,
  comment,
  variation,
  recordedValues,
  notationScroller,
} = styles;

/** A move symbol stands right after its move. Every other symbol stands after a space. */
const moveSymbols: Record<MoveSymbol, true> = {
  "!": true,
  "?": true,
  "!!": true,
  "??": true,
  "!?": true,
  "?!": true,
};

type Props = {
  mainLine: readonly NotationMove[];
  startComments: readonly string[];
  currentPlace: readonly number[];
  onGoTo: (place: number[]) => void;
};

/** The recorded evaluation and clock of the current move, then the moves of the game. */
export function NotationFace({
  picture,
  onGoTo,
}: {
  picture: GamePicture;
  onGoTo: Props["onGoTo"];
}) {
  return (
    <>
      {(picture.evaluation !== undefined || picture.clock !== undefined) && (
        <ul className={recordedValues} aria-label="Recorded move values">
          {picture.evaluation !== undefined && (
            <li>
              Evaluation <strong>{picture.evaluation}</strong>
            </li>
          )}
          {picture.clock !== undefined && (
            <li>
              {picture.clock.side === "white" ? "White clock" : "Black clock"}{" "}
              <strong>{picture.clock.time}</strong>
            </li>
          )}
        </ul>
      )}
      <div className={notationScroller}>
        <Notation
          mainLine={picture.notation}
          startComments={picture.startComments}
          currentPlace={picture.place}
          onGoTo={onGoTo}
        />
      </div>
    </>
  );
}

function Notation({ mainLine, startComments, currentPlace, onGoTo }: Props) {
  return (
    <ol className={notation}>
      {startComments.length > 0 && (
        <li>
          <Comments texts={startComments} />
        </li>
      )}
      <Moves
        moves={mainLine}
        currentPlace={currentPlace.join()}
        onGoTo={onGoTo}
      />
    </ol>
  );
}

function Comments({ texts }: { texts: readonly string[] }) {
  return texts.length > 0 && <span className={comment}>{texts.join(" ")}</span>;
}

type MovesProps = {
  moves: readonly NotationMove[];
  currentPlace: string;
  onGoTo: (place: number[]) => void;
};

function Moves({ moves, currentPlace, onGoTo }: MovesProps) {
  return moves.map((move, index) => {
    const moveBefore = moves[index - 1];
    const numbered =
      move.side === "white" ||
      moveBefore === undefined ||
      moveBefore.variations.length > 0 ||
      moveBefore.commentsAfter.length > 0 ||
      move.commentsBefore.length > 0;
    const symbols = move.symbols
      .map((symbol) => (symbol in moveSymbols ? symbol : ` ${symbol}`))
      .join("");
    return (
      <li key={move.place.join()}>
        <Comments texts={move.commentsBefore} />
        <span className={step}>
          {numbered && (
            <span className={moveNumber}>
              {`${move.number}${move.side === "white" ? "." : "..."}`}
            </span>
          )}
          <button
            type="button"
            className={moveText}
            aria-current={
              move.place.join() === currentPlace ? "true" : undefined
            }
            onClick={() => onGoTo(move.place)}
          >
            {`${move.text}${symbols}`}
          </button>
        </span>
        <Comments texts={move.commentsAfter} />
        {move.variations.map((variationMoves) => (
          <span key={variationMoves[0]?.place.join()} className={variation}>
            (
            <ol className={line}>
              <Moves
                moves={variationMoves}
                currentPlace={currentPlace}
                onGoTo={onGoTo}
              />
            </ol>
            )
          </span>
        ))}
      </li>
    );
  });
}
