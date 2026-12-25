import { useEffect, useState, useSyncExternalStore } from "react";
import type { PageApp } from "../../component";
import { CreditNotice } from "../../controls/CloudCatalog";
import styles from "../../controls/CollectionPage.module.css";
import type { CloudCopy } from "../../generated/CloudCopy";
import type { CloudCopyDownload } from "../../generated/CloudCopyDownload";
import type { CloudCreditLink } from "../../generated/CloudCreditLink";
import type { CloudFile } from "../../generated/CloudFile";
import type { CloudOffer } from "../../generated/CloudOffer";
import type { CloudOffers } from "../../generated/CloudOffers";
import { ask, errorText } from "../../ipc";
import page from "./CloudCopies.module.css";
import { databaseCreated, openDatabase } from "./DatabasesPage";
import { cloudMessages } from "./positionSearch";

const { button, line, refusal } = styles;
const { list, head, entry, fileName, actions, again } = page;

type Kept = {
  copies: readonly CloudCopy[];
  offers: CloudOffers | undefined;
  asking: boolean;
  /** The download that was asked for last and not paused since. */
  active: { collection: string } | undefined;
  errors: Readonly<Record<string, string>>;
  /** Why the list of the copies cannot be read. */
  problem: string | undefined;
};

let kept: Kept = {
  copies: [],
  offers: undefined,
  asking: false,
  active: undefined,
  errors: {},
  problem: undefined,
};
let resumed = false;
const listeners = new Set<() => void>();

function keep(change: Partial<Kept>) {
  kept = { ...kept, ...change };
  for (const notify of listeners) notify();
}

function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}

const current = () => kept;

function report(collection: string, error?: unknown) {
  const { [collection]: _, ...errors } = kept.errors;
  keep({
    errors:
      error === undefined
        ? errors
        : { ...errors, [collection]: errorText(error) },
  });
}

async function readCopies() {
  try {
    const { copies } = await ask({ type: "ListCloudCopies" });
    keep({ copies, problem: undefined });
  } catch (error) {
    keep({ problem: errorText(error) });
  }
}

/** Rust answers a download at its end, so the list shows how far it is until then. */
async function download(
  collection: string,
  app: PageApp,
  destination?: string,
) {
  if (kept.active !== undefined) return;
  report(collection);
  const active = { collection };
  keep({ active });
  const timer = setInterval(() => void readCopies(), 500);
  try {
    const { copies } = await ask({
      type: "DownloadCloudCopy",
      collection,
      ...(destination !== undefined && { destination }),
    });
    clearInterval(timer);
    keep({ copies });
    const copy = copies.find((copy) => copy.collection === collection);
    if (copy?.installed && !copy.download) {
      databaseCreated(app);
      // An open list of the replaced file reads the new one.
      app.tell("databaseWritten", { path: copy.path });
    }
  } catch (error) {
    report(collection, error);
  } finally {
    clearInterval(timer);
    if (kept.active === active) keep({ active: undefined });
  }
}

async function choose(
  { collection, name }: CloudOffer,
  app: PageApp,
  choosePlace: boolean,
) {
  try {
    const { path } = await ask({
      type: choosePlace ? "PickNewDatabasePath" : "PlaceNewDatabase",
      name,
    });
    if (path) await download(collection, app, path);
  } catch (error) {
    report(collection, error);
  }
}

async function stop(
  type: "PauseCloudCopy" | "CancelCloudCopy",
  collection: string,
) {
  report(collection);
  // Rust can wait a while for the last bytes, which must not hold up the player.
  if (kept.active?.collection === collection) keep({ active: undefined });
  try {
    keep({ copies: (await ask({ type, collection })).copies });
  } catch (error) {
    report(collection, error);
  }
}

function askForOffers() {
  if (kept.asking) return;
  keep({ asking: true });
  void ask({ type: "OfferCloudCopies" })
    .then(
      ({ answer }) => keep({ offers: answer }),
      () => keep({ offers: { type: "Refused", refusal: "Failed" } }),
    )
    .finally(() => keep({ asking: false }));
}

async function remove({ collection, path }: CloudCopy, app: PageApp) {
  report(collection);
  try {
    keep({
      copies: (await ask({ type: "RemoveCloudCopy", collection })).copies,
    });
    app.closeDocument(path);
    databaseCreated(app);
  } catch (error) {
    report(collection, error);
  }
}

/** The first look at Files goes on with a download that the end of the app cut off. */
export async function resumeDownload(app: PageApp) {
  if (resumed) return;
  resumed = true;
  await readCopies();
  for (const { collection, download: unfinished } of kept.copies)
    if (unfinished?.stage === "Interrupted") await download(collection, app);
}

function size(bytes: number) {
  return bytes < 1e9
    ? `${(bytes / 1e6).toFixed(1)} MB`
    : `${(bytes / 1e9).toFixed(1)} GB`;
}

/** An update also checks the earlier copy, which can be the longer one. */
const percent = ({ received, file }: CloudCopyDownload) =>
  `${Math.min(100, Math.floor((received / file.bytes) * 100))}%`;

function describe({ games, bytes, date }: CloudFile) {
  const day = new Date(`${date}T00:00:00Z`).toLocaleDateString("en-GB", {
    dateStyle: "long",
    timeZone: "UTC",
  });
  return `${games.toLocaleString("en")} games · ${size(bytes)} · ${day}`;
}

/** A finished copy with its newer version, if there is one. */
function Finished({
  copy,
  installed,
  newer,
  app,
  busy,
  showFolder,
}: {
  copy: CloudCopy;
  installed: CloudFile;
  newer: CloudOffer | undefined;
  app: PageApp;
  busy: boolean;
  showFolder: () => void;
}) {
  const [asking, setAsking] = useState(false);
  const { collection, name, path, changed } = copy;
  return (
    <>
      <button type="button" className={button} onClick={showFolder}>
        Show in folder
      </button>
      <button
        type="button"
        className="actionButton mainButton"
        onClick={() =>
          openDatabase({ path, title: name, background: false }, app)
        }
      >
        Open database
      </button>
      <p>
        Saved as <bdi>{path}</bdi>
      </p>
      {newer && (
        <div className={actions}>
          <span>
            {newer.readable
              ? `Newer version: ${describe(newer.file)}`
              : "Update Zobrist to download the newer version."}
          </span>
          {newer.readable && (
            <button
              type="button"
              className={button}
              disabled={busy}
              onClick={() => void download(collection, app)}
            >
              Update
            </button>
          )}
        </div>
      )}
      {newer?.readable && changed && (
        <p>
          Your copy has changed since the download. It stays in Files, and the
          newer version is saved beside it.
        </p>
      )}
      <div className={actions}>
        {asking ? (
          <>
            <span>
              {changed
                ? "Delete this copy with all changes made in it?"
                : `Delete this copy and free ${size(installed.bytes)}?`}
            </span>
            <button
              type="button"
              className={button}
              onClick={() => {
                setAsking(false);
                void remove(copy, app);
              }}
            >
              Delete copy
            </button>
            <button
              type="button"
              className={button}
              onClick={() => setAsking(false)}
            >
              Keep
            </button>
          </>
        ) : (
          <button
            type="button"
            className={button}
            onClick={() => setAsking(true)}
          >
            Remove from this computer…
          </button>
        )}
      </div>
    </>
  );
}

function Progress({
  collection,
  download: unfinished,
  active,
  resume,
}: {
  collection: string;
  download: CloudCopyDownload;
  active: boolean;
  resume: (() => void) | undefined;
}) {
  const [asking, setAsking] = useState(false);
  const { file, stage, received, message } = unfinished;
  const amount = `${size(received)} of ${size(file.bytes)}`;
  const stopped = stage === "Paused" || stage === "Interrupted";
  const state = {
    Loading: `Downloading ${percent(unfinished)} · ${amount}`,
    Waiting: `No connection, trying again · ${amount}`,
    Checking: `Checking the file ${percent(unfinished)}`,
    Paused: `Paused · ${amount}`,
    Interrupted: `Paused · ${amount}`,
  }[stage];
  return (
    <>
      <p role="status">{active && stopped ? "Starting…" : state}</p>
      <progress aria-label="Download" value={received} max={file.bytes} />
      {message && <p>{message}</p>}
      {asking ? (
        <div className={actions}>
          <span>Delete the {size(received)} that are here?</span>
          <button
            type="button"
            className={button}
            onClick={() => {
              setAsking(false);
              void stop("CancelCloudCopy", collection);
            }}
          >
            Delete download
          </button>
          <button
            type="button"
            className={button}
            onClick={() => setAsking(false)}
          >
            Keep
          </button>
        </div>
      ) : (
        <div className={actions}>
          {stopped ? (
            <button
              type="button"
              className="actionButton mainButton"
              disabled={!resume}
              onClick={resume}
            >
              Continue
            </button>
          ) : (
            <button
              type="button"
              className={button}
              onClick={() => void stop("PauseCloudCopy", collection)}
            >
              Pause
            </button>
          )}
          <button
            type="button"
            className={button}
            onClick={() => setAsking(true)}
          >
            Cancel download…
          </button>
        </div>
      )}
    </>
  );
}

/** The collections that can be downloaded and those that already were. */
export function CloudCopyList({
  state: { copies, offers, asking, active, errors, problem },
  app,
}: {
  state: Kept;
  app: PageApp;
}) {
  const [failure, setFailure] = useState<string>();
  const openLink = (link: CloudCreditLink) => {
    const failed = () => setFailure("Could not open the browser.");
    setFailure(undefined);
    void ask({ type: "OpenCloudCredit", link }).then(({ opened }) => {
      if (!opened) failed();
    }, failed);
  };
  const offered = offers?.type === "Offered" ? offers.offers : [];
  const rows = [
    ...copies.map((copy) => ({
      collection: copy.collection,
      name: copy.name,
      file: copy.download?.file ?? copy.installed,
      copy,
      offer: undefined,
    })),
    ...offered
      .filter(
        ({ collection }) =>
          !copies.some((copy) => copy.collection === collection),
      )
      .map((offer) => ({ ...offer, copy: undefined, offer })),
  ];
  return (
    <section aria-label="Zobrist databases" className={list}>
      <div className={head}>
        <h2>Zobrist databases</h2>
      </div>
      <p className={line}>
        Saves a whole database on your computer. You can open and search it
        without internet.
      </p>
      {rows.map(({ collection, name, file, copy, offer }) => (
        <section key={collection} className={entry} aria-label={name}>
          <div className={fileName}>
            <h3>{name}</h3>
            {file && <small>{describe(file)}</small>}
          </div>
          {offer &&
            (offer.readable ? (
              <>
                <button
                  type="button"
                  className={button}
                  disabled={!!active}
                  onClick={() => void choose(offer, app, true)}
                >
                  Choose place…
                </button>
                <button
                  type="button"
                  className="actionButton mainButton"
                  disabled={!!active}
                  onClick={() => void choose(offer, app, false)}
                >
                  Download
                </button>
                {active?.collection === collection && (
                  <p role="status">Starting…</p>
                )}
              </>
            ) : (
              <p>Update Zobrist to download this database.</p>
            ))}
          {copy?.download && (
            <Progress
              collection={collection}
              download={copy.download}
              active={active?.collection === collection}
              resume={active ? undefined : () => void download(collection, app)}
            />
          )}
          {copy?.installed && copy.download && (
            <p>Your earlier copy stays usable until the new one is checked.</p>
          )}
          {copy?.installed && !copy.download && (
            <Finished
              copy={copy}
              installed={copy.installed}
              newer={offered.find(
                (offer) =>
                  offer.collection === collection &&
                  offer.file.sha256 !== copy.installed?.sha256,
              )}
              app={app}
              busy={!!active}
              showFolder={() => {
                setFailure(undefined);
                void ask({ type: "RevealDatabase", path: copy.path }).catch(
                  (cause: unknown) => setFailure(errorText(cause)),
                );
              }}
            />
          )}
          {errors[collection] && (
            <p role="alert" className={refusal}>
              {errors[collection]}
            </p>
          )}
          {file && <CreditNotice text={file.notice} onOpenLink={openLink} />}
        </section>
      ))}
      {[failure, problem].map(
        (message) =>
          message && (
            <p key={message} role="alert" className={refusal}>
              {message}
            </p>
          ),
      )}
      {offers?.type === "Refused" && (
        <div className={again}>
          <p>{cloudMessages[offers.refusal]}</p>
          <button
            type="button"
            className={button}
            disabled={asking}
            onClick={askForOffers}
          >
            Try again
          </button>
        </div>
      )}
    </section>
  );
}

/** What the Import page says below the name of the place. Nothing, if there is nothing to download. */
export function placeDetail({ copies, offers }: Kept): string | undefined {
  const running = copies.find((copy) => copy.download)?.download;
  if (running)
    return running.stage === "Paused" || running.stage === "Interrupted"
      ? `Paused at ${percent(running)}`
      : `Downloading ${percent(running)}`;
  return copies.length > 0 ||
    (offers?.type === "Offered" && offers.offers.length > 0)
    ? "For use without internet"
    : undefined;
}

/** Asks what there is to download, so that the Import page can list the place. */
export function CloudCopyOffer({
  active,
  tell,
}: {
  active: boolean;
  tell: (detail: string | undefined) => void;
}) {
  const detail = placeDetail(useSyncExternalStore(subscribe, current));
  useEffect(() => tell(detail), [tell, detail]);
  useEffect(() => {
    if (!active) return;
    askForOffers();
    void readCopies();
  }, [active]);
  return null;
}

export function CloudCopies({ app }: { app: PageApp }) {
  return (
    <CloudCopyList state={useSyncExternalStore(subscribe, current)} app={app} />
  );
}
