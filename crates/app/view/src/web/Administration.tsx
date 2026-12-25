import { useEffect, useState } from "react";
import { searchText } from "../controls/searchText";
import { Accounts } from "./Accounts";
import { type Client, type Feedback, message } from "./api";

const parts = ["Accounts", "Feedback"] as const;

/** Everything that only administrators see. The server refuses these requests to anyone else. */
export function Administration({ api }: { api: Client }) {
  const [part, setPart] = useState<(typeof parts)[number]>("Accounts");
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
      {part === "Accounts" && <Accounts api={api} />}
      {part === "Feedback" && <Inbox api={api} />}
    </>
  );
}

function Inbox({ api }: { api: Client }) {
  const [items, setItems] = useState<Feedback[]>();
  const [warning, setWarning] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const request = new AbortController();
    api
      .feedback(request.signal)
      .then(({ items, warning }) => {
        setItems(items);
        setWarning(warning ?? "");
      })
      .catch((error) => {
        if (!request.signal.aborted) setError(message(error));
      });
    return () => request.abort();
  }, [api]);

  async function mark(item: Feedback, done: boolean) {
    setBusy(true);
    setError("");
    try {
      const marked = await api.markFeedback(item, done);
      setItems((items) =>
        items?.map((item) => (item.id === marked.id ? marked : item)),
      );
    } catch (error) {
      setError(message(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {[error, warning].filter(Boolean).map((text) => (
        <p className="notice" role="alert" key={text}>
          {text}
        </p>
      ))}
      {!items && !error && (
        <p className="notice" role="status">
          Loading feedback…
        </p>
      )}
      {items && <FeedbackList items={items} busy={busy} mark={mark} />}
    </>
  );
}

export type Filter = {
  state: "open" | "done" | "all";
  app: Feedback["app"] | "all";
  term: string;
};

export function filtered(items: Feedback[], { state, app, term }: Filter) {
  const wanted = searchText(term.trim());
  return items.filter(
    (item) =>
      (state === "all" || item.done === (state === "done")) &&
      (app === "all" || item.app === app) &&
      [item.text, item.account.name, item.account.email ?? item.account.id]
        .map(searchText)
        .some((text) => text.includes(wanted)),
  );
}

const apps = { web: "Web", desktop: "Desktop" };
const clock = new Intl.DateTimeFormat("en", {
  dateStyle: "medium",
  timeStyle: "short",
});

export function FeedbackList({
  items,
  busy,
  mark,
}: {
  items: Feedback[];
  busy: boolean;
  mark: (item: Feedback, done: boolean) => void;
}) {
  const [filter, setFilter] = useState<Filter>({
    state: "open",
    app: "all",
    term: "",
  });
  const shown = filtered(items, filter);
  return (
    <>
      <search className="filters">
        <select
          aria-label="State"
          value={filter.state}
          onChange={(event) =>
            setFilter({
              ...filter,
              state: event.target.value as Filter["state"],
            })
          }
        >
          <option value="open">Open</option>
          <option value="done">Done</option>
          <option value="all">Open and done</option>
        </select>
        <select
          aria-label="App"
          value={filter.app}
          onChange={(event) =>
            setFilter({ ...filter, app: event.target.value as Filter["app"] })
          }
        >
          <option value="all">All apps</option>
          <option value="web">{apps.web}</option>
          <option value="desktop">{apps.desktop}</option>
        </select>
        <input
          type="search"
          aria-label="Search feedback"
          placeholder="Search feedback"
          autoComplete="off"
          value={filter.term}
          onChange={(event) =>
            setFilter({ ...filter, term: event.target.value })
          }
        />
      </search>
      <p className="notice" role="status">
        {items.length === 0
          ? "No feedback yet."
          : `${shown.length} of ${items.length} shown`}
      </p>
      <ul className="inbox">
        {shown.map((item) => (
          <li key={item.id}>
            <div className="sender">
              <strong>{item.account.name}</strong>
              <span>{item.account.email ?? item.account.id}</span>
              <span>
                {apps[item.app]}
                {item.version && ` ${item.version}`}
              </span>
              <time dateTime={new Date(item.time * 1000).toISOString()}>
                {clock.format(item.time * 1000)}
              </time>
            </div>
            <p>{item.text}</p>
            <button
              type="button"
              className="actionButton"
              disabled={busy}
              onClick={() => mark(item, !item.done)}
            >
              {item.done ? "Reopen" : "Mark as done"}
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}
