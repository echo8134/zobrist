import { ChevronDown } from "lucide-react";
import {
  type ReactNode,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { isSaveKey } from "../component";
import type { EditableTag } from "../generated/EditableTag";
import type { GamePicture } from "../generated/GamePicture";
import type { GameResult } from "../generated/GameResult";
import styles from "./GameDataForm.module.css";
import { type Tab, tagValue } from "./tabs";

const {
  dialog,
  heading,
  form,
  field,
  fieldName,
  control,
  refused,
  hint,
  choice,
  actions,
} = styles;

/** The fields in the order of the form, two in a row. */
const fields = ["White", "Black", "Event", "Site", "Date", "Round"] as const;

const results: readonly { result: GameResult; text: string }[] = [
  { result: "unknown", text: "*" },
  { result: "whiteWin", text: "1-0" },
  { result: "blackWin", text: "0-1" },
  { result: "draw", text: "1/2-1/2" },
];

const refusedDate =
  "Write the date as 2026.11.26. Use ?? for a part that is unknown.";
const refusedText = "This text cannot be written into a game file.";

type Props = {
  mode: Exclude<Tab["gameData"], "closed">;
  children: ReactNode;
  picture: GamePicture;
  /** Sends the text of a field and tells whether Rust took it. */
  onSetTag: (tag: EditableTag, text: string) => Promise<boolean>;
  onSetResult: (result: GameResult) => void;
  onSave: () => void;
  onClose: () => void;
};

export function GameDataForm({
  mode,
  children,
  picture,
  onSetTag,
  onSetResult,
  onSave,
  onClose,
}: Props) {
  const resultId = useId();
  const headingId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = dialogRef.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  return (
    <dialog
      className={dialog}
      ref={dialogRef}
      aria-labelledby={headingId}
      onCancel={(event) => {
        event.preventDefault();
        const focused = document.activeElement;
        if (focused instanceof HTMLInputElement) focused.blur();
        onClose();
      }}
    >
      <h2 className={heading} id={headingId}>
        {mode === "openToSave" ? "Save game" : "Game data"}
      </h2>
      {children}
      <form
        className={form}
        aria-label="Game data"
        onSubmit={(event) => {
          event.preventDefault();
          if (mode === "openToSave") onSave();
        }}
      >
        {fields.map((name) => (
          <Field
            key={name}
            name={name}
            value={tagValue(picture, name)}
            onSend={(text) => onSetTag(name, text)}
          />
        ))}
        <div className={field}>
          <label className={fieldName} htmlFor={resultId}>
            Result
          </label>
          <div className={choice}>
            <select
              id={resultId}
              className={control}
              value={picture.result}
              onChange={(event) => {
                const chosen = results.find(
                  ({ result }) => result === event.target.value,
                );
                if (chosen !== undefined) {
                  onSetResult(chosen.result);
                }
              }}
            >
              {results.map(({ result, text }) => (
                <option key={result} value={result}>
                  {text}
                </option>
              ))}
            </select>
            <ChevronDown aria-hidden="true" />
          </div>
        </div>
        <div className={actions}>
          {mode === "openToSave" && (
            <button className="actionButton" type="submit">
              Save
            </button>
          )}
          <button className="actionButton" type="button" onClick={onClose}>
            {mode === "openToSave" ? "Cancel" : "Close"}
          </button>
        </div>
      </form>
    </dialog>
  );
}

type FieldProps = {
  name: EditableTag;
  /** The value of the tag in the picture. */
  value: string;
  onSend: (text: string) => Promise<boolean>;
};

function Field({ name, value, onSend }: FieldProps) {
  const id = useId();
  const hintId = useId();
  const [typed, setTyped] = useState(value);
  // The text that Rust refused. The field keeps it and marks itself, and this is the one
  // text of the form that the picture does not have.
  const [refusedTyped, setRefusedTyped] = useState<string>();
  const [sent, setSent] = useState<string>();
  const [valueSeen, setValueSeen] = useState(value);
  if (valueSeen !== value) {
    // The field starts again from the picture when its tag changes there. A text that the
    // player typed on while Rust answered the text before stays, because no picture has it.
    setValueSeen(value);
    const text = typed.trim();
    if (text === valueSeen || text === sent) {
      setTyped(value);
    }
    setRefusedTyped(undefined);
  }

  const send = async () => {
    // Rust takes white space at the ends away, so it makes no difference here either.
    const text = typed.trim();
    if (text === value) {
      setTyped(value);
      setRefusedTyped(undefined);
    } else if (text !== refusedTyped) {
      setSent(text);
      const taken = await onSend(text);
      setRefusedTyped(taken ? undefined : text);
    }
  };

  const isRefused = refusedTyped !== undefined;
  return (
    <div className={field}>
      <label className={fieldName} htmlFor={id}>
        {name}
      </label>
      <input
        id={id}
        className={isRefused ? `${control} ${refused}` : control}
        type="text"
        autoComplete="off"
        spellCheck={false}
        value={typed}
        aria-invalid={isRefused}
        aria-describedby={isRefused ? hintId : undefined}
        onChange={(event) => setTyped(event.target.value)}
        onBlur={() => void send()}
        onKeyDown={(event) => {
          // A save takes the text of the field with it.
          if (event.key === "Enter" || isSaveKey(event)) {
            void send();
          }
        }}
      />
      {isRefused && (
        <span id={hintId} className={hint}>
          {name === "Date" ? refusedDate : refusedText}
        </span>
      )}
    </div>
  );
}
