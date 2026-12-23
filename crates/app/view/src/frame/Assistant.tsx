import { Copy } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import styles from "./Assistant.module.css";

const { feedback, note, field, details, actions, copied, refusal } = styles;

export function Assistant({
  version: answer,
}: {
  version: Promise<{ version: string }>;
}) {
  const [message, setMessage] = useState("");
  const [detailed, setDetailed] = useState(false);
  const [version, setVersion] = useState<string | null>();
  const [result, setResult] = useState<"copied" | "refused">();
  const latestCopy = useRef(0);
  const preview = useRef<HTMLTextAreaElement>(null);
  const id = useId();

  useEffect(() => {
    void answer.then(
      ({ version }) => setVersion(version),
      () => setVersion(null),
    );
  }, [answer]);

  const report = !message.trim()
    ? ""
    : detailed
      ? `${message}\n\nTechnical details\nApp: Zobrist desktop\nVersion: ${version}`
      : message;

  function forgetCopy() {
    latestCopy.current++;
    setResult(undefined);
  }

  async function copy() {
    const request = ++latestCopy.current;
    setResult(undefined);
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          "text/plain": new Blob([report], { type: "text/plain" }),
        }),
      ]);
      if (request === latestCopy.current) setResult("copied");
    } catch {
      if (request !== latestCopy.current) return;
      setResult("refused");
      preview.current?.focus();
      preview.current?.select();
    }
  }

  return (
    <section className={feedback} aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>Beta feedback</h2>
      <p className={note}>
        Write your feedback, check the preview, then copy it. Copying puts it on
        your clipboard only. You choose where to paste it, and Zobrist sends
        nothing.
      </p>
      <div className={field}>
        <label htmlFor={`${id}-message`}>Your feedback</label>
        <textarea
          id={`${id}-message`}
          aria-describedby={`${id}-warning`}
          placeholder="What happened, and what did you expect?"
          autoComplete="off"
          spellCheck={false}
          value={message}
          onChange={(event) => {
            forgetCopy();
            setMessage(event.currentTarget.value);
          }}
        />
        <p id={`${id}-warning`} className={note}>
          Leave out passwords, access codes, private games and anything else you
          would not share.
        </p>
      </div>
      <div className={details}>
        <input
          id={`${id}-details`}
          type="checkbox"
          aria-describedby={`${id}-contents`}
          checked={detailed}
          disabled={!version}
          onChange={(event) => {
            forgetCopy();
            setDetailed(event.currentTarget.checked);
          }}
        />
        <label htmlFor={`${id}-details`}>Include technical details</label>
        <p id={`${id}-contents`} className={note}>
          {version === null
            ? "Technical details are unavailable. You can still copy your message."
            : "Adds only the app name and version."}
        </p>
      </div>
      <div className={field}>
        <label htmlFor={`${id}-preview`}>Preview</label>
        <textarea
          id={`${id}-preview`}
          ref={preview}
          readOnly
          placeholder="The exact text to copy appears here."
          autoComplete="off"
          spellCheck={false}
          value={report}
        />
      </div>
      <div className={actions}>
        <button
          type="button"
          className="actionButton"
          disabled={!report}
          onClick={copy}
        >
          <Copy aria-hidden="true" />
          Copy feedback
        </button>
        <p role="status" className={copied}>
          {result === "copied" &&
            "Copied to your clipboard. Paste it where you want to share it."}
        </p>
      </div>
      {result === "refused" && (
        <p role="alert" className={refusal}>
          Could not copy your feedback to the clipboard. The preview is
          selected. Copy it with your usual keyboard shortcut.
        </p>
      )}
    </section>
  );
}
