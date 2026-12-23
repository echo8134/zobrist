import { useLayoutEffect, useRef } from "react";
import { type GameEdit, isSaveKey } from "../component";
import type { GamePicture } from "../generated/GamePicture";
import styles from "./AnnotationPanel.module.css";
import { symbols } from "./moveTools";

const { annotationPanel, commentField, symbolRow, symbolButton } = styles;

type Annotation = Extract<
  GameEdit,
  { type: "SetComment" | "SetMoveSymbol" | "SetPositionSymbol" }
>;

type RowProps<Symbol extends string> = {
  symbols: readonly (readonly [Symbol, string])[];
  setSymbol: Symbol | null;
  disabled: boolean;
  onSet: (symbol: Symbol | null) => void;
};

function SymbolRow<Symbol extends string>({
  symbols,
  setSymbol,
  disabled,
  onSet,
}: RowProps<Symbol>) {
  return (
    <div className={symbolRow}>
      {symbols.map(([symbol, name]) => (
        <button
          key={symbol}
          type="button"
          className={symbolButton}
          aria-label={name}
          aria-pressed={symbol === setSymbol}
          disabled={disabled}
          onClick={() => onSet(symbol === setSymbol ? null : symbol)}
        >
          {symbol}
        </button>
      ))}
    </div>
  );
}

type Props = {
  picture: GamePicture;
  /** Resolves to the picture of the answer, or to null when the game took no edit. */
  onAnnotate: (annotation: Annotation) => Promise<GamePicture | null>;
  /** Leaves out the symbols, for a host that takes only comments. */
  commentOnly?: boolean;
};

export function AnnotationPanel({
  picture,
  onAnnotate,
  commentOnly = false,
}: Props) {
  const field = useRef<HTMLTextAreaElement>(null);
  const commentInField = useRef("");
  const sentText = useRef<string>(undefined);
  useLayoutEffect(() => {
    const comment = picture.comment;
    // The field takes the comment of a new picture while it holds the comment of the picture
    // before or the text that it sent. A text that the player typed on while Rust answered
    // stays, because no picture has it.
    if (
      field.current !== null &&
      [commentInField.current, sentText.current].includes(field.current.value)
    ) {
      field.current.value = comment;
    }
    commentInField.current = comment;
    sentText.current = undefined;
  }, [picture]);
  const sendComment = (text: string) => {
    // A slow answer leaves time for a second blur or key. The same text goes out once.
    if (text === picture.comment || text === sentText.current) return;
    sentText.current = text;
    const unsent = () => {
      // Without an answer no picture has the text. It stays in the field for another try.
      if (sentText.current === text) sentText.current = undefined;
    };
    void onAnnotate({ type: "SetComment", text }).then((answer) => {
      if (!answer) unsent();
    }, unsent);
  };
  const atStart = picture.place.length === 0;

  return (
    <div className={annotationPanel}>
      <textarea
        ref={field}
        className={commentField}
        aria-label="Comment"
        onBlur={(event) => sendComment(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && event.ctrlKey) {
            event.preventDefault();
            sendComment(event.currentTarget.value);
          } else if (isSaveKey(event)) {
            // A save takes the text of the field with it.
            sendComment(event.currentTarget.value);
          }
        }}
      />
      {!commentOnly && (
        <>
          <SymbolRow
            symbols={symbols.move}
            setSymbol={picture.moveSymbol}
            disabled={atStart}
            onSet={(symbol) =>
              void onAnnotate({ type: "SetMoveSymbol", symbol })
            }
          />
          <SymbolRow
            symbols={symbols.position}
            setSymbol={picture.positionSymbol}
            disabled={atStart}
            onSet={(symbol) =>
              void onAnnotate({ type: "SetPositionSymbol", symbol })
            }
          />
        </>
      )}
    </div>
  );
}
