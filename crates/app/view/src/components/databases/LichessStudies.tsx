import { Download, FolderInput, RefreshCw } from "lucide-react";
import { useContext, useEffect, useState } from "react";
import { AccountRevision, type PageApp } from "../../component";
import styles from "../../controls/CollectionPage.module.css";
import { searchText } from "../../controls/searchText";
import type { LichessStudy } from "../../generated/LichessStudy";
import { ask, errorText } from "../../ipc";
import { importGames, useDatabases } from "./DatabasesPage";
import page from "./Imports.module.css";
import { LatestImport } from "./LatestImport";

const { button, line, refusal } = styles;
const {
  head,
  tools,
  note,
  studySearch,
  studyList,
  openStudy,
  studyName,
  studyId,
  hint,
} = page;

type Account = { name: string | null } | { error: string };

/** The studies of the connected Lichess account, each one ready to import. */
export function LichessStudies({
  app,
  active,
}: {
  app: PageApp;
  active: boolean;
}) {
  const [account, setAccount] = useState<Account>();
  const [attempt, retry] = useState(0);
  const accounts = useContext(AccountRevision);
  useEffect(() => {
    setAccount(undefined);
    if (!active) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      try {
        const { name, pending } = await ask({ type: "LichessStudyAccount" });
        if (!current) return;
        // While the browser asks the player, the page still says what is missing.
        setAccount({ name });
        if (pending) timer = setTimeout(read, 500);
      } catch (cause) {
        if (current) setAccount({ error: errorText(cause) });
      }
    }
    void read();
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [active, attempt, accounts]);
  if (!active || !account) return null;
  if ("error" in account)
    return (
      <p className={refusal} role="status">
        {account.error}{" "}
        <button
          type="button"
          className={button}
          onClick={() => retry(attempt + 1)}
        >
          Retry Lichess
        </button>
      </p>
    );
  if (!account.name)
    return (
      <section aria-label="My Lichess Studies">
        <div className={head}>
          <h2>Lichess</h2>
        </div>
        <p className={line}>
          Connect your Lichess account in User, and your studies appear here.
        </p>
        <button
          type="button"
          className="actionButton mainButton"
          onClick={() => app.tell("connectAccount", { service: "Lichess" })}
        >
          Open User
        </button>
      </section>
    );
  return <Studies key={account.name} name={account.name} app={app} />;
}

type Listing =
  | { kind: "Loading" }
  | { kind: "Error"; message: string }
  | { kind: "Ready"; studies: LichessStudy[] };

async function readStudies(name: string, show: (listing: Listing) => void) {
  show({ kind: "Loading" });
  try {
    const { studies } = await ask({ type: "ListLichessStudies", name });
    show({ kind: "Ready", studies });
  } catch (cause) {
    show({ kind: "Error", message: errorText(cause) });
  }
}

function Studies({ name, app }: { name: string; app: PageApp }) {
  const busy = useDatabases(false, false).activity !== "Ready";
  const [listing, setListing] = useState<Listing>({ kind: "Loading" });
  const [title, setTitle] = useState("");
  useEffect(() => void readStudies(name, setListing), [name]);
  const term = searchText(title.trim());
  const visible =
    listing.kind === "Ready"
      ? listing.studies.filter((study) => {
          return searchText(study.name).includes(term);
        })
      : null;
  const start = ({ id, name: study }: LichessStudy, choosePlace: boolean) =>
    importGames(
      "Lichess",
      study,
      { type: "ImportLichessStudy", name, id },
      { choosePlace },
    );
  return (
    <section aria-label="My Lichess Studies">
      <div className={head}>
        <h2>Lichess studies {visible && <span>{visible.length}</span>}</h2>
        <div className={tools}>
          <input
            type="search"
            className={studySearch}
            aria-label="Search Lichess studies"
            placeholder="Search"
            spellCheck={false}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
          />
          <button
            type="button"
            className={button}
            aria-label="Refresh Lichess studies"
            disabled={busy || listing.kind === "Loading"}
            onClick={() => void readStudies(name, setListing)}
          >
            <RefreshCw aria-hidden="true" />
            Refresh
          </button>
        </div>
        <LatestImport place="Lichess" app={app} />
      </div>
      <p className={listing.kind === "Error" ? refusal : note} role="status">
        {listing.kind === "Loading"
          ? "Loading studies…"
          : listing.kind === "Error"
            ? listing.message
            : visible?.length
              ? `Connected as ${name}. Import saves all chapters of a study as a database with the study's name.`
              : term
                ? "No matching studies."
                : "You have no studies on Lichess."}
      </p>
      {visible && (
        <StudyList
          studies={visible}
          busy={busy}
          onImport={(study) => start(study, false)}
          onChoosePlace={(study) => start(study, true)}
        />
      )}
    </section>
  );
}

export function StudyList({
  studies,
  busy,
  onImport,
  onChoosePlace,
}: {
  studies: LichessStudy[];
  busy: boolean;
  onImport: (study: LichessStudy) => void;
  onChoosePlace: (study: LichessStudy) => void;
}) {
  const names = new Map<string, number>();
  for (const { name } of studies) names.set(name, (names.get(name) ?? 0) + 1);
  return (
    <ul className={studyList}>
      {studies.map((study) => {
        const { name, id } = study;
        const duplicate = (names.get(name) ?? 0) > 1;
        const label = duplicate ? `${name} (${id})` : name;
        return (
          <li key={id}>
            <button
              type="button"
              className={openStudy}
              aria-label={`Import ${label}`}
              title={`Import ${label} into your library`}
              disabled={busy}
              onClick={() => onImport(study)}
            >
              <Download aria-hidden="true" />
              <span className={studyName}>
                {name}
                {duplicate && <small className={studyId}>{id}</small>}
              </span>
              <small className={hint}>Import</small>
            </button>
            <button
              type="button"
              aria-label={`Choose a place for ${label}`}
              title={`Import ${label} and choose where to save it…`}
              disabled={busy}
              onClick={() => onChoosePlace(study)}
            >
              <FolderInput aria-hidden="true" />
              <span>Choose place…</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
