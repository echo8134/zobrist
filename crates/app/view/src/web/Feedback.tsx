import { type Client, message } from "./api";

const LIMIT = 10_000;

export type Draft = {
  text: string;
  anonymous?: boolean;
  state?: "sending" | "sent";
  error?: string;
};

export async function send(
  api: Client,
  { text, anonymous = false }: Draft,
  setDraft: (draft: Draft) => void,
) {
  setDraft({ text, anonymous, state: "sending" });
  try {
    await api.sendFeedback(text, anonymous);
    // The choice stays, so that a second message never carries a name by surprise.
    setDraft({ text: "", anonymous, state: "sent" });
  } catch (error) {
    setDraft({ text, anonymous, error: message(error) });
  }
}

/**
 * The caller keeps the whole draft. A look at the board drops this form, and a new one
 * must neither lose the text nor allow changes that the end of a running send would erase.
 */
export function FeedbackForm({
  api,
  draft,
  setDraft,
}: {
  api: Client;
  draft: Draft;
  setDraft: (draft: Draft) => void;
}) {
  const { text, anonymous = false, state, error } = draft;
  // The server counts characters too, not the two units that JavaScript needs for some of them.
  const length = [...text.trim()].length;
  const tooLong = length > LIMIT;

  return (
    <form
      className="feedback"
      onSubmit={(event) => {
        event.preventDefault();
        void send(api, draft, setDraft);
      }}
    >
      <label>
        What does not work, and what do you miss?
        <textarea
          rows={8}
          autoComplete="off"
          value={text}
          readOnly={state === "sending"}
          onChange={(event) =>
            setDraft({ text: event.target.value, anonymous })
          }
        />
      </label>
      <label className="choice">
        <input
          type="checkbox"
          checked={anonymous}
          disabled={state === "sending"}
          onChange={(event) =>
            setDraft({ text, anonymous: event.target.checked })
          }
        />
        Send without my name
      </label>
      <p>
        {anonymous
          ? "Your account is not stored with it, so nobody can answer you. It arrives on the next day, because the time could show who you are. So can what you write."
          : "The name and email address of your account are sent with it."}{" "}
        Leave out passwords and access codes.
      </p>
      {tooLong && (
        <p role="alert">
          Your feedback has {length.toLocaleString("en")} characters. Shorten it
          to {LIMIT.toLocaleString("en")}.
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      {state === "sent" && (
        <p role="status">
          {anonymous
            ? "Thank you. Your feedback arrives on the next day."
            : "Thank you. Your feedback is in."}
        </p>
      )}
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
