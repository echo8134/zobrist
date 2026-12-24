import { ChevronDown, Download, UserRoundCheck } from "lucide-react";
import {
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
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
import { ChessComImport } from "./ChessComImport";
import {
  cancelChessComImport,
  chessComImport,
  downloadLichessGames,
  importChessComGames,
  importReport,
  type LichessJob,
  lichessDownload,
} from "./gameImports";
import styles from "./MyGamesPage.module.css";

const {
  bar,
  popup,
  trigger,
  content,
  rows: rowList,
  open: openRow,
  refusal,
  panel,
  actions,
  action,
} = styles;

type ImportService = "Lichess" | "Chess.com";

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
  importFrom,
  chessComBusy,
}: {
  rows: readonly MyGamesRow[];
  open: (row: MyGamesRow, background: boolean) => void;
  importFrom: (service: ImportService) => void;
  chessComBusy: boolean;
}) {
  if (rows.length === 0)
    return (
      <div className="emptyState">
        <UserRoundCheck aria-hidden="true" />
        <h2>Bring your own games together</h2>
        <p role="status">
          No collections here yet. Import your games, or open the menu of a
          database in Files and choose Use as, then My games, or add a tag that
          shows in My games.
        </p>
        <div>
          <button
            type="button"
            className="actionButton"
            disabled={chessComBusy}
            onClick={() => importFrom("Lichess")}
          >
            Import from Lichess
          </button>
          <button
            type="button"
            className="actionButton"
            onClick={() => importFrom("Chess.com")}
          >
            Import from Chess.com
          </button>
        </div>
      </div>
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

export function LichessImport({
  account,
  error,
  job,
  download,
  start,
  startDownload,
  connect,
  close,
}: {
  account: LichessRow | undefined;
  error: string;
  job: LichessJob | undefined;
  download: LichessJob | null;
  start: (name: string, from: string, to: string) => void;
  startDownload: (name: string, from: string, to: string) => void;
  connect: () => void;
  close: () => void;
}) {
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const reversed = reversedDates(from, to);
  const busy = !!job?.busy || !!download?.busy;
  const disabled = !from || !to || reversed || busy;
  const dismiss = (
    <button type="button" className={action} onClick={close}>
      Close
    </button>
  );
  const connected =
    !error && account?.state === "Connected" ? account.name : undefined;
  // A result belongs to its account. A running task stays in view under any account.
  const status = (
    <>
      {job && (job.busy || job.name === connected) && (
        <output className={job.failed ? refusal : undefined}>
          {job.name === connected ? job.message : `${job.name}: ${job.message}`}
        </output>
      )}
      {download && (download.busy || download.name === connected) && (
        <span role="status" className={download.failed ? refusal : undefined}>
          {download.name}: {download.message}
        </span>
      )}
    </>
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
        <>
          <p role="status">Connected as {account.name}</p>
          <form
            aria-label="Public Lichess games"
            onSubmit={(event) => {
              event.preventDefault();
              if (!disabled) start(account.name, from, to);
            }}
          >
            <p>
              Choose the first and the last day in UTC. Import adds the new
              games to the collection of this account in Files. Download adds
              the games to a PGN file you choose, and overlapping downloads can
              add the same game twice.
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
              <button type="submit" className={action} disabled={disabled}>
                Import games
              </button>
              <button
                type="button"
                className={action}
                disabled={disabled}
                onClick={() => startDownload(account.name, from, to)}
              >
                Download games
              </button>
              {dismiss}
            </div>
            {status}
          </form>
        </>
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
      {connected === undefined && status}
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
  const chessCom = useSyncExternalStore(
    chessComImport.subscribe,
    chessComImport.current,
    chessComImport.current,
  );
  const download = useSyncExternalStore(
    lichessDownload.subscribe,
    lichessDownload.current,
    lichessDownload.current,
  );
  // On returning to My games, a task that is still running is in view again.
  const [importing, setImporting] = useState<ImportService | null>(
    chessCom?.busy ? "Chess.com" : download?.busy ? "Lichess" : null,
  );
  const [account, setAccount] = useState<LichessRow>();
  const [accountError, setAccountError] = useState("");
  const [job, setJob] = useState<LichessJob>();
  // A second press arrives before the busy state disables the button.
  const running = useRef(false);

  async function importGames(name: string, from: string, to: string) {
    if (running.current) return;
    running.current = true;
    const show = (busy: boolean, failed: boolean, message: string) =>
      setJob({ name, busy, failed, message });
    show(true, false, "Importing games…");
    try {
      const answer = await ask({ type: "ImportLichessGames", name, from, to });
      show(false, false, importReport(answer));
      if (answer.added > 0) {
        app.tell("databaseWritten", { path: answer.path });
      }
      app.tell("libraryChanged", undefined);
    } catch (cause) {
      show(false, true, errorText(cause));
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
    if (!active || importing !== "Lichess") return;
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
                  // The panel of a running Chess.com import holds its Cancel button.
                  disabled: !!chessCom?.busy,
                  run: () => setImporting("Lichess"),
                },
                {
                  name: "Import from Chess.com",
                  disabled: false,
                  run: () => setImporting("Chess.com"),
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
        {importing === "Lichess" && (
          <LichessImport
            account={account}
            error={accountError}
            job={job}
            download={download}
            start={(name, from, to) => void importGames(name, from, to)}
            startDownload={(name, from, to) =>
              void downloadLichessGames(name, from, to, app)
            }
            connect={() => app.tell("connectAccount", { service: "Lichess" })}
            close={() => setImporting(null)}
          />
        )}
        {importing === "Chess.com" && (
          <ChessComImport
            active={active}
            job={chessCom}
            start={(name, month) => void importChessComGames(name, month, app)}
            cancel={() => void cancelChessComImport()}
            onAccountChange={() => app.tell("accountsChanged", undefined)}
            close={() => setImporting(null)}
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
              importFrom={setImporting}
              chessComBusy={!!chessCom?.busy}
            />
          )
        )}
      </div>
    </>
  );
}
