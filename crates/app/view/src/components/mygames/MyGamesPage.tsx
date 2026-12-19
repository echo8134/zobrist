import { ChevronDown, Download, UserRoundCheck } from "lucide-react";
import { useContext, useEffect, useRef, useState } from "react";
import {
  AccountRevision,
  LibraryRevision,
  type PageApp,
} from "../../component";
import { DateRange, reversedDates } from "../../controls/DateRange";
import { Menu } from "../../controls/Menu";
import type { CollectionCard } from "../../generated/CollectionCard";
import type { CollectionTag } from "../../generated/CollectionTag";
import type { DatabaseEntry } from "../../generated/DatabaseEntry";
import type { LichessRow } from "../../generated/LichessRow";
import { ask, errorText } from "../../ipc";
import styles from "./MyGamesPage.module.css";

const {
  bar,
  popup,
  trigger,
  content,
  rows: rowList,
  open: openRow,
  empty,
  refusal,
  panel,
  actions,
  action,
} = styles;

export type MyGamesRow = {
  path: string;
  /** The name that Files reads out for the collection. */
  name: string;
  title: string;
  /** The path, when another row has the same title. */
  subtitle: string;
  /** The names of the player's tags on the collection. */
  tags: string[];
};

/**
 * The collections of Files that belong on this page, each one once: those used as My games
 * and those with a tag that is shown here. Files keeps the only list.
 */
export function myGamesRows(
  entries: readonly DatabaseEntry[],
  cards: { readonly [path in string]?: CollectionCard },
  tags: readonly CollectionTag[],
): MyGamesRow[] {
  const titles = new Map<string, number>();
  const shown = entries.flatMap((entry) => {
    const card = cards[entry.path];
    const assigned = tags.filter(({ collections }) =>
      collections.includes(entry.path),
    );
    if (
      card?.role !== "MyGames" &&
      !assigned.some(({ showInMyGames }) => showInMyGames)
    )
      return [];
    const name = card?.title || entry.name;
    const title = card?.title || entry.name.replace(/\.zobrist$/i, "") || name;
    titles.set(title, (titles.get(title) ?? 0) + 1);
    return [
      {
        path: entry.path,
        name,
        title,
        tags: assigned.map((tag) => tag.name),
      },
    ];
  });
  return shown.map((row) => ({
    ...row,
    subtitle: (titles.get(row.title) ?? 0) > 1 ? row.path : "",
  }));
}

export function MyGamesList({
  rows,
  open,
}: {
  rows: readonly MyGamesRow[];
  open: (row: MyGamesRow, background: boolean) => void;
}) {
  if (rows.length === 0)
    return (
      <p className={empty} role="status">
        No collections here yet. In Files, open the menu of a database and
        choose Use as, then My games, or add a tag that shows in My games.
        Import brings in your Lichess games.
      </p>
    );
  return (
    <ul className={rowList} aria-label="My games collections">
      {rows.map((row) => (
        <li key={row.path}>
          <button
            type="button"
            className={openRow}
            aria-label={row.name}
            aria-description={row.path}
            onClick={(event) => open(row, event.ctrlKey || event.metaKey)}
            onMouseDown={(event) => {
              if (event.button === 1) event.preventDefault();
            }}
            onAuxClick={(event) => {
              if (event.button === 1) {
                event.preventDefault();
                open(row, true);
              }
            }}
          >
            <UserRoundCheck aria-hidden="true" />
            <span>
              {row.title}
              {row.subtitle && <small>{row.subtitle}</small>}
              {row.tags.length > 0 && (
                <small data-tags="">{row.tags.join(" · ")}</small>
              )}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** What the last import did, in the words the page shows. */
export function importReport(
  {
    added,
    skipped,
    leftOut,
  }: { added: number; skipped: number; leftOut: number },
  title: string,
) {
  const games = (count: number) => `${count} ${count === 1 ? "game" : "games"}`;
  return [
    added > 0 ? `Added ${games(added)} to ${title}.` : "No new games.",
    skipped > 0 && `Skipped ${games(skipped)} already in the collection.`,
    leftOut > 0 &&
      `Left out ${games(leftOut)} that zobrist could not read, such as a chess variant.`,
  ]
    .filter(Boolean)
    .join(" ");
}

export type ImportJob = { busy: boolean; failed: boolean; message: string };

export function LichessImport({
  account,
  error,
  job,
  start,
  connect,
  close,
}: {
  account: LichessRow | undefined;
  error: string;
  job: ImportJob | undefined;
  start: (name: string, from: string, to: string) => void;
  connect: () => void;
  close: () => void;
}) {
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const reversed = reversedDates(from, to);
  const busy = !!job?.busy;
  const dismiss = (
    <button type="button" className={action} onClick={close}>
      Close
    </button>
  );
  return (
    <section className={panel} aria-label="Import from Lichess">
      <h2>Import from Lichess</h2>
      {error ? (
        <>
          <p role="alert" className={refusal}>
            {error}
          </p>
          <div className={actions}>{dismiss}</div>
        </>
      ) : account?.state === "Connected" ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (from && to && !reversed && !busy) start(account.name, from, to);
          }}
        >
          <p role="status">Connected as {account.name}</p>
          <p>
            Choose the first and the last day in UTC. New games go to the
            collection of this account in Files.
          </p>
          <DateRange
            from={from}
            to={to}
            disabled={busy}
            onChange={(start, end) => {
              setFrom(start);
              setTo(end);
            }}
          />
          {reversed && (
            <span role="alert" className={refusal}>
              From must be on or before To.
            </span>
          )}
          <div className={actions}>
            <button
              type="submit"
              className={action}
              disabled={!from || !to || reversed || busy}
            >
              Import games
            </button>
            {dismiss}
          </div>
          {job && (
            <output className={job.failed ? refusal : undefined}>
              {job.message}
            </output>
          )}
        </form>
      ) : account ? (
        <>
          <p role="status">
            No Lichess account is connected. Connect it in User, then return
            here.
          </p>
          <div className={actions}>
            <button type="button" className={action} onClick={connect}>
              Open User
            </button>
            {dismiss}
          </div>
        </>
      ) : null}
    </section>
  );
}

type Listing = { rows: MyGamesRow[] } | { error: string };

async function readListing(): Promise<Listing> {
  try {
    const [{ entries }, { cards, tags }] = await Promise.all([
      ask({ type: "ListDatabases" }),
      ask({ type: "LibraryCards" }),
    ]);
    return { rows: myGamesRows(entries, cards, tags) };
  } catch (cause) {
    return { error: errorText(cause) };
  }
}

export function MyGamesPage({
  app,
  active,
}: {
  app: PageApp;
  active: boolean;
}) {
  const titles = useRef<HTMLDivElement>(null);
  const accounts = useContext(AccountRevision);
  const library = useContext(LibraryRevision);
  const [listing, setListing] = useState<Listing>();
  const [menu, setMenu] = useState(false);
  const [importing, setImporting] = useState(false);
  const [account, setAccount] = useState<LichessRow>();
  const [accountError, setAccountError] = useState("");
  const [job, setJob] = useState<ImportJob>();
  // A second press arrives before the busy state disables the button.
  const running = useRef(false);

  async function importGames(name: string, from: string, to: string) {
    if (running.current) return;
    running.current = true;
    setJob({ busy: true, failed: false, message: "Importing games…" });
    try {
      const answer = await ask({ type: "ImportLichessGames", name, from, to });
      const title = (answer.path.split(/[\\/]/).pop() ?? "").replace(
        /\.zobrist$/i,
        "",
      );
      setJob({
        busy: false,
        failed: false,
        message: importReport(answer, title),
      });
      if (answer.added > 0) {
        app.tell("databaseWritten", { path: answer.path });
      }
      app.tell("libraryChanged", undefined);
    } catch (cause) {
      setJob({ busy: false, failed: true, message: errorText(cause) });
    } finally {
      running.current = false;
    }
  }

  // Files may have changed a role, a name or the list since the last visit.
  useEffect(() => {
    if (!active) return;
    let current = true;
    void readListing().then((next) => {
      if (current) setListing(next);
    });
    return () => {
      current = false;
    };
  }, [active, library]);

  // This reads the saved link only. No game is requested before the player asks.
  useEffect(() => {
    if (!active || !importing) return;
    let current = true;
    setAccount(undefined);
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      try {
        const { name, pending } = await ask({ type: "LichessStudyAccount" });
        if (!current) return;
        if (pending) timer = setTimeout(read, 500);
        else
          setAccount(
            name ? { state: "Connected", name } : { state: "NotConnected" },
          );
        setAccountError("");
      } catch (cause) {
        if (current) setAccountError(errorText(cause));
      }
    }
    void read();
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [active, importing, accounts]);

  return (
    <>
      <div role="toolbar" aria-label="My games" className={bar}>
        <div className={popup} ref={titles}>
          <button
            type="button"
            className={trigger}
            aria-haspopup="menu"
            aria-expanded={menu}
            onClick={() => setMenu(!menu)}
          >
            <Download aria-hidden="true" />
            Import
            <ChevronDown aria-hidden="true" />
          </button>
          {menu && (
            <Menu
              name="Import"
              entries={[
                {
                  name: "Import from Lichess",
                  disabled: false,
                  run: () => setImporting(true),
                },
                {
                  name: "Import from Chess.com",
                  disabled: true,
                  run: () => {},
                },
              ]}
              placement={{ titles }}
              onClose={(reason) => {
                if (reason === "dismiss")
                  titles.current?.querySelector("button")?.focus();
                setMenu(false);
              }}
            />
          )}
        </div>
      </div>
      <div className={content}>
        {importing && (
          <LichessImport
            account={account}
            error={accountError}
            job={job}
            start={(name, from, to) => void importGames(name, from, to)}
            connect={() => app.tell("connectAccount", { service: "Lichess" })}
            close={() => setImporting(false)}
          />
        )}
        {listing && "error" in listing ? (
          <p role="alert" className={refusal}>
            {listing.error}
          </p>
        ) : (
          listing && (
            <MyGamesList
              rows={listing.rows}
              open={({ path, title }, background) =>
                app.tell("openDatabase", { path, title, background })
              }
            />
          )
        )}
      </div>
    </>
  );
}
