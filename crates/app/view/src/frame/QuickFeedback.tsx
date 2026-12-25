import {
  Bug,
  ChevronDown,
  ChevronUp,
  Copy,
  Heart,
  Lightbulb,
  X,
} from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import type { Shown } from "../board/tabs";
import { IconButton } from "../controls/IconButton";
import { ask } from "../ipc";
import type { Step } from "./FeedbackSteps";
import { pageEntry } from "./IconBar";
import styles from "./QuickFeedback.module.css";

const {
  box,
  head,
  kinds: kindRow,
  text: textField,
  note,
  more: moreChoices,
  choice,
  link,
  foot,
  copy: copyButton,
  copied,
  refusal,
} = styles;

const kinds = [
  { name: "It's broken", icon: Bug },
  { name: "I have an idea", icon: Lightbulb },
  { name: "I like this", icon: Heart },
] as const;
type Kind = (typeof kinds)[number]["name"];

/** Names what the player looks at, never a file, a game or a player. */
export function placeOf(shown: Shown) {
  if (shown.shownTab !== undefined) return "Board";
  if (shown.documentPath !== undefined) return "Database";
  return pageEntry(shown.page).name;
}

export function reportOf({
  kind,
  text,
  place,
  app,
  steps,
}: {
  kind?: Kind | undefined;
  text: string;
  place?: string | undefined;
  app?: string | undefined;
  steps?: readonly Step[] | undefined;
}) {
  if (!text.trim()) return "";
  const additions = [
    place && `Page: ${place}`,
    app && `App: ${app}`,
    steps?.length && `Last steps: ${steps.join(", ")}`,
  ].filter(Boolean);
  return [kind, text.trim(), additions.join("\n")].filter(Boolean).join("\n\n");
}

function systemName() {
  if (navigator.platform.startsWith("Win")) return "Windows";
  return navigator.platform.startsWith("Mac") ? "macOS" : "Linux";
}

function Choice({
  name,
  adds,
  checked,
  disabled,
  onChange,
}: {
  name: string;
  adds: ReactNode;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <div className={choice}>
      <input
        id={id}
        type="checkbox"
        aria-describedby={`${id}-adds`}
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.currentTarget.checked)}
      />
      <label htmlFor={id}>{name}</label>
      <p id={`${id}-adds`} className={note}>
        {adds}
      </p>
    </div>
  );
}

/** A box over the page, so that the player still sees what they write about. */
export function QuickFeedback({
  open,
  place,
  steps,
  onClose,
  onFullPage,
}: {
  open: boolean;
  place: string;
  /** The last steps in this window, oldest first. */
  steps: readonly Step[];
  onClose: () => void;
  onFullPage: () => void;
}) {
  const id = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const [kind, setKind] = useState<Kind>();
  const [text, setText] = useState("");
  const [more, setMore] = useState(false);
  const [withPlace, setWithPlace] = useState(true);
  const [withApp, setWithApp] = useState(true);
  const [withSteps, setWithSteps] = useState(false);
  const [version, setVersion] = useState<string>();
  /** What the last copy held, and whether the clipboard took it. */
  const [result, setResult] = useState<{ report: string; taken: boolean }>();

  useEffect(() => {
    void ask({ type: "Version" }).then(
      (answer) => setVersion(answer.version),
      // The report then goes without the version.
      () => {},
    );
  }, []);
  useEffect(() => {
    if (open) field.current?.focus();
  }, [open]);

  const app = version && `Zobrist desktop ${version}, ${systemName()}`;
  const report = reportOf({
    kind,
    text,
    place: withPlace ? place : undefined,
    app: withApp ? app : undefined,
    steps: withSteps ? steps : undefined,
  });
  // Any change makes the last result out of date.
  const current = result?.report === report ? result : undefined;
  const added = [
    withPlace && place,
    withApp && app,
    withSteps && steps.length > 0 && "your last steps",
  ].filter(Boolean);

  async function copy() {
    let taken = true;
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          "text/plain": new Blob([report], { type: "text/plain" }),
        }),
      ]);
    } catch {
      taken = false;
    }
    setResult({ report, taken });
  }

  function close() {
    if (current?.taken) {
      setKind(undefined);
      setText("");
      setResult(undefined);
    }
    onClose();
  }

  return (
    <div
      role="dialog"
      aria-labelledby={`${id}-title`}
      className={box}
      hidden={!open}
      onKeyDown={(event) => {
        // The page behind the box has its own use for Escape.
        if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
        event.stopPropagation();
        close();
      }}
    >
      <header className={head}>
        <h2 id={`${id}-title`}>What's on your mind?</h2>
        <IconButton name="Close feedback" icon={X} onClick={close} />
      </header>
      <div className={kindRow}>
        {kinds.map(({ name, icon: Icon }) => (
          <button
            key={name}
            type="button"
            aria-pressed={kind === name}
            onClick={() => {
              setKind(kind === name ? undefined : name);
              field.current?.focus();
            }}
          >
            <Icon />
            {name}
          </button>
        ))}
      </div>
      <textarea
        ref={field}
        className={textField}
        aria-label="Your feedback"
        placeholder="One sentence is enough."
        rows={3}
        autoComplete="off"
        value={text}
        onChange={(event) => setText(event.currentTarget.value)}
      />
      {more ? (
        <div className={moreChoices}>
          <Choice
            name="The page I am on"
            adds={place}
            checked={withPlace}
            onChange={setWithPlace}
          />
          <Choice
            name="App version and system"
            adds={app ?? "The version is not available."}
            checked={withApp && app !== undefined}
            disabled={app === undefined}
            onChange={setWithApp}
          />
          <Choice
            name="My last steps"
            adds={steps.length ? steps.join(", ") : "No steps yet."}
            checked={withSteps && steps.length > 0}
            disabled={steps.length === 0}
            onChange={setWithSteps}
          />
          <button type="button" className={link} onClick={onFullPage}>
            Record steps on the full page
          </button>
        </div>
      ) : (
        added.length > 0 && (
          <p className={note}>Goes along: {added.join(" · ")}</p>
        )
      )}
      {current && !current.taken && (
        <>
          <p role="alert" className={refusal}>
            Could not copy your feedback. Copy the selected text with your
            keyboard shortcut.
          </p>
          <textarea
            className={textField}
            aria-label="Text to copy"
            readOnly
            rows={4}
            value={report}
            ref={(element) => {
              element?.focus();
              element?.select();
            }}
          />
        </>
      )}
      <p role="status" className={copied}>
        {current?.taken &&
          "Thank you! It is on your clipboard. Paste it where you want to share it."}
      </p>
      <footer className={foot}>
        <button
          type="button"
          className={link}
          aria-expanded={more}
          onClick={() => setMore(!more)}
        >
          {more ? <ChevronUp /> : <ChevronDown />}
          {more ? "Less" : "Add more"}
        </button>
        <button
          type="button"
          className={copyButton}
          disabled={!report}
          onClick={copy}
        >
          <Copy />
          Copy
        </button>
      </footer>
    </div>
  );
}
