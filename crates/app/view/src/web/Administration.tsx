import { useEffect, useState } from "react";
import { Accounts } from "./Accounts";
import { type Client, type Destination, message } from "./api";
import { Cases } from "./Cases";
import { Errors } from "./Errors";
import { Log } from "./Log";
import { Overview } from "./Overview";
import { Server } from "./Server";

const parts = [
  "Overview",
  "Sign-ups",
  "Accounts",
  "Feedback",
  "Log",
  "Email",
  "Errors",
  "Server",
] as const;

/** Everything that only administrators see. The server refuses these requests to anyone else. */
export function Administration({ api }: { api: Client }) {
  const [part, setPart] = useState<(typeof parts)[number]>("Overview");
  return (
    <>
      <nav className="parts" aria-label="Administration">
        {parts.map((name) => (
          <button
            key={name}
            type="button"
            className="actionButton"
            aria-current={part === name ? "page" : undefined}
            onClick={() => setPart(name)}
          >
            {name}
          </button>
        ))}
      </nav>
      {part === "Overview" && <Overview api={api} open={setPart} />}
      {(part === "Sign-ups" || part === "Accounts") && (
        <Accounts key={part} api={api} signUps={part === "Sign-ups"} />
      )}
      {part === "Feedback" && <Cases api={api} />}
      {part === "Log" && <Log api={api} />}
      {part === "Email" && <Emails api={api} />}
      {part === "Errors" && <Errors api={api} />}
      {part === "Server" && <Server api={api} />}
    </>
  );
}

function Emails({ api }: { api: Client }) {
  const [destination, setDestination] = useState<Destination>();
  const [changes, setChanges] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const request = new AbortController();
    api
      .destination(request.signal)
      .then(setDestination)
      .catch((error) => {
        if (!request.signal.aborted) setError(message(error));
      });
    return () => request.abort();
  }, [api]);

  async function change(answer: Promise<Destination>) {
    setBusy(true);
    setError("");
    try {
      setDestination(await answer);
      setChanges((changes) => changes + 1);
    } catch (error) {
      setError(message(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {error && (
        <p className="notice" role="alert">
          {error}
        </p>
      )}
      {destination === undefined && !error && (
        <p className="notice" role="status">
          Loading email settings…
        </p>
      )}
      {destination !== undefined && (
        <EmailSettings
          // Each change starts a new form, which no longer holds the key.
          key={changes}
          destination={destination}
          busy={busy}
          start={(to, key) => void change(api.sendEmails(to, key))}
          stop={() => void change(api.stopEmails())}
        />
      )}
    </>
  );
}

export function EmailSettings({
  destination,
  busy,
  start,
  stop,
}: {
  destination: Destination;
  busy: boolean;
  start: (to: string, key: string) => void;
  stop: () => void;
}) {
  return (
    <form
      className="feedback"
      autoComplete="off"
      onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const entered = new FormData(form);
        start(
          String(entered.get("to")).trim(),
          String(entered.get("key")).trim(),
        );
      }}
    >
      <p role="status">
        {destination
          ? `Each new feedback is emailed to ${destination.to}.`
          : "Feedback is not emailed. You find it only on this page."}
      </p>
      <label>
        Email address
        <input
          name="to"
          type="email"
          required
          defaultValue={destination?.to}
          disabled={busy}
        />
      </label>
      <label>
        Key from Resend
        <input
          name="key"
          type="password"
          autoComplete="off"
          required
          disabled={busy}
        />
      </label>
      <p>
        Create the key in Resend with the permission "Sending access". Resend
        must have verified the domain of the address. Zobrist first sends a test
        email and keeps the key only if that works. It never shows the key
        again.
      </p>
      <div className="choices">
        <button type="submit" className="primary" disabled={busy}>
          {busy ? "Working…" : destination ? "Change" : "Turn on"}
        </button>
        {destination && (
          <button
            type="button"
            className="actionButton"
            disabled={busy}
            onClick={stop}
          >
            Turn off
          </button>
        )}
      </div>
    </form>
  );
}
