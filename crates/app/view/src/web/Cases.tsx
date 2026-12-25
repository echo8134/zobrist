import { useEffect, useId, useState } from "react";
import { searchText } from "../controls/searchText";
import { clock } from "./Accounts";
import {
  type Case,
  type CasePage,
  type CaseState,
  type Client,
  message,
  type Person,
} from "./api";

const NOTES_LIMIT = 10_000;

export function Cases({ api }: { api: Client }) {
  const [page, setPage] = useState<CasePage>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const request = new AbortController();
    api
      .cases(request.signal)
      .then(setPage)
      .catch((error) => {
        if (!request.signal.aborted) setError(message(error));
      });
    return () => request.abort();
  }, [api]);

  async function change(answer: Promise<CasePage>) {
    setBusy(true);
    setError("");
    try {
      setPage(await answer);
      return true;
    } catch (error) {
      setError(message(error));
      return false;
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {[error, page?.warning].filter(Boolean).map((text) => (
        <p className="notice" role="alert" key={text}>
          {text}
        </p>
      ))}
      {!page && !error && (
        <p className="notice" role="status">
          Loading feedback…
        </p>
      )}
      {page && (
        <CaseList
          cases={page.cases}
          busy={busy}
          save={(number, state, notes) =>
            change(api.changeCase(number, { state, notes }))
          }
          move={(id, number) => void change(api.moveMessage(id, number))}
          remove={(number, id) => {
            if (
              window.confirm(
                "Delete this message? There is no button to undo it. If it is the last one of its case, the notes go too. An email about it stays in the mailbox.",
              )
            )
              void change(api.deleteMessage(number, id));
          }}
        />
      )}
    </>
  );
}

const states: Record<CaseState, string> = {
  new: "New",
  inProgress: "In progress",
  waitingForPlayer: "Waiting for player",
  done: "Done",
};
const stateNames = Object.entries(states) as [CaseState, string][];
const apps = { web: "Web", desktop: "Desktop" };
// The server counts its days in this zone.
const calendar = new Intl.DateTimeFormat("en", {
  dateStyle: "medium",
  timeZone: "UTC",
});

export type Filter = {
  state: CaseState | "open" | "all";
  app: keyof typeof apps | "all";
  term: string;
  /** Only cases with a message of this account. */
  sender?: Person;
};

/** A case stays whole, also when only one of its messages fits. */
export function filtered(
  cases: Case[],
  { state, app, term, sender }: Filter,
): Case[] {
  const wanted = searchText(term.trim());
  return cases.filter(
    (item) =>
      (state === "all" ||
        (state === "open" ? item.state !== "done" : item.state === state)) &&
      (`${item.number}` === wanted.replace(/^#/, "") ||
        searchText(item.notes).includes(wanted) ||
        item.messages.some(({ text, account }) =>
          [text, account?.name, account?.email ?? account?.id].some(
            (text) => text && searchText(text).includes(wanted),
          ),
        )) &&
      item.messages.some(
        (message) =>
          (app === "all" || message.app === app) &&
          (!sender || message.account?.id === sender.id),
      ),
  );
}

type Save = (
  number: number,
  state: CaseState,
  notes: string,
) => Promise<boolean>;
/** Moves a message into the case, or into a new one without a number. */
type Move = (id: string, number?: number) => void;
type Remove = (number: number, id: string) => void;

export function CaseList({
  cases,
  busy,
  save,
  move,
  remove,
}: {
  cases: Case[];
  busy: boolean;
  save: Save;
  move: Move;
  remove: Remove;
}) {
  // Kept here, because a filter or a search can hide a case while its notes are not saved.
  const [drafts, setDrafts] = useState<Record<number, string | undefined>>({});
  const [filter, setFilter] = useState<Filter>({
    state: "open",
    app: "all",
    term: "",
  });
  const { sender, ...unsent } = filter;
  const shown = filtered(cases, filter);
  const write = (number: number, draft?: string) =>
    setDrafts((drafts) => ({ ...drafts, [number]: draft }));
  /** The last message takes the notes along, and the server only knows what is saved. */
  async function moveWithNotes(from: Case, id: string, to?: number) {
    const joined =
      from.messages.length === 1
        ? cases.filter(({ number }) => number === from.number || number === to)
        : [];
    for (const { number, state, notes } of joined) {
      const draft = drafts[number];
      if (draft === undefined) continue;
      if (draft !== notes && !(await save(number, state, draft))) return;
      write(number);
    }
    move(id, to);
  }
  return (
    <>
      <search className="filters">
        <select
          aria-label="Status"
          value={filter.state}
          onChange={(event) =>
            setFilter({
              ...filter,
              state: event.target.value as Filter["state"],
            })
          }
        >
          <option value="open">All open</option>
          {stateNames.map(([state, name]) => (
            <option key={state} value={state}>
              {name}
            </option>
          ))}
          <option value="all">All</option>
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
          placeholder="Search by number, words or player"
          autoComplete="off"
          value={filter.term}
          onChange={(event) =>
            setFilter({ ...filter, term: event.target.value })
          }
        />
        {sender && (
          <button
            type="button"
            className="actionButton"
            onClick={() => setFilter(unsent)}
          >
            {`Only ${sender.name} ✕`}
          </button>
        )}
      </search>
      <p className="notice" role="status">
        {cases.length === 0
          ? "No feedback yet."
          : `${shown.length} of ${cases.length} cases shown. A case goes with its notes a year after its newest message.`}
      </p>
      <ul className="inbox">
        {shown.map((item) => (
          <CaseEntry
            key={item.number}
            item={item}
            draft={drafts[item.number]}
            write={(draft) => write(item.number, draft)}
            busy={busy}
            save={save}
            move={(id, number) => void moveWithNotes(item, id, number)}
            remove={remove}
            show={(sender) =>
              setFilter({ state: "all", app: "all", term: "", sender })
            }
          />
        ))}
      </ul>
    </>
  );
}

function CaseEntry({
  item: { number, state, notes, messages },
  draft,
  write,
  busy,
  save,
  move,
  remove,
  show,
}: {
  item: Case;
  /** Nothing until somebody writes, so that notes from a joined case appear here too. */
  draft: string | undefined;
  write: (draft?: string) => void;
  busy: boolean;
  save: Save;
  move: Move;
  remove: Remove;
  show: (sender: Person) => void;
}) {
  const written = draft ?? notes;
  const tooLong = [...written].length > NOTES_LIMIT;
  const name = useId();
  return (
    <li className="case">
      <div className="sender">
        <strong id={name}>{`Case ${number}`}</strong>
        <select
          aria-label={`Status of case ${number}`}
          value={state}
          disabled={busy}
          onChange={async (event) => {
            const state = event.target.value as CaseState;
            if (await save(number, state, written)) write();
          }}
        >
          {stateNames.map(([state, name]) => (
            <option key={state} value={state}>
              {name}
            </option>
          ))}
        </select>
      </div>
      {messages.map(({ id, account, time, app, version, text, notEmailed }) => (
        <article key={id}>
          <div className="sender">
            {account ? (
              <>
                <button
                  type="button"
                  title="Show everything from this player"
                  onClick={() => show(account)}
                >
                  {account.name}
                </button>
                <span>{account.email ?? account.id}</span>
              </>
            ) : (
              <strong>Without a name</strong>
            )}
            <span>
              {apps[app]}
              {version && ` ${version}`}
            </span>
            <time dateTime={new Date(time * 1000).toISOString()}>
              {(account ? clock : calendar).format(time * 1000)}
            </time>
            {notEmailed && <span className="missing">Not emailed</span>}
          </div>
          <p>{text}</p>
          <details>
            <summary>
              {account ? "Move this message" : "Move or delete this message"}
            </summary>
            <form
              className="filters"
              onSubmit={(event) => {
                event.preventDefault();
                const form = new FormData(event.currentTarget);
                move(id, Number(form.get("number")));
              }}
            >
              <label>
                To case{" "}
                <input
                  name="number"
                  type="number"
                  min={1}
                  required
                  disabled={busy}
                />
              </label>
              <button type="submit" className="actionButton" disabled={busy}>
                Move
              </button>
              {messages.length > 1 && (
                <button
                  type="button"
                  className="actionButton"
                  disabled={busy}
                  onClick={() => move(id)}
                >
                  To a new case
                </button>
              )}
              {!account && (
                <button
                  type="button"
                  className="actionButton"
                  disabled={busy}
                  onClick={() => remove(number, id)}
                >
                  Delete
                </button>
              )}
            </form>
          </details>
        </article>
      ))}
      <form
        className="notes"
        onSubmit={async (event) => {
          event.preventDefault();
          if (await save(number, state, written)) write();
        }}
      >
        <label>
          Notes, only for administrators
          <textarea
            rows={Math.min(written.split("\n").length + 1, 12)}
            autoComplete="off"
            value={written}
            readOnly={busy}
            onChange={(event) => write(event.target.value)}
          />
        </label>
        {tooLong && (
          <p role="alert">
            {`Shorten the notes to ${NOTES_LIMIT.toLocaleString("en")} characters.`}
          </p>
        )}
        {written !== notes && (
          <button
            type="submit"
            className="actionButton"
            aria-describedby={name}
            disabled={busy || tooLong}
          >
            Save notes
          </button>
        )}
      </form>
    </li>
  );
}
