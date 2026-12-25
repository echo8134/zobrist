import { useState } from "react";
import { type Client, message } from "./api";

const LIMIT = 10_000;

/** The caller keeps the text, so that it survives a look at the board. */
export function FeedbackForm({
  api,
  text,
  setText,
}: {
  api: Client;
  text: string;
  setText: (text: string) => void;
}) {
  const [state, setState] = useState<"sending" | "sent">();
  const [error, setError] = useState("");
  // The server counts characters too, not the two units that JavaScript needs for some of them.
  const length = [...text.trim()].length;
  const tooLong = length > LIMIT;

  async function send() {
    setState("sending");
    setError("");
    try {
      await api.sendFeedback(text);
      setText("");
      setState("sent");
    } catch (error) {
      setError(message(error));
      setState(undefined);
    }
  }

  return (
    <form
      className="feedback"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <label>
        What does not work, and what do you miss?
        <textarea
          rows={8}
          autoComplete="off"
          value={text}
          readOnly={state === "sending"}
          onChange={(event) => {
            setText(event.target.value);
            setState(undefined);
          }}
        />
      </label>
      <p>
        The name and email address of your account are sent with it. Leave out
        passwords and access codes.
      </p>
      {tooLong && (
        <p role="alert">
          Your feedback has {length.toLocaleString("en")} characters. Shorten it
          to {LIMIT.toLocaleString("en")}.
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      {state === "sent" && <p role="status">Thank you. Your feedback is in.</p>}
      <button
        type="submit"
        className="primary"
        disabled={!length || tooLong || state === "sending"}
      >
        {state === "sending" ? "Sending…" : "Send"}
      </button>
    </form>
  );
}
