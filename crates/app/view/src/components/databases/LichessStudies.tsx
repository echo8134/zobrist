import { Download, FolderInput, RefreshCw } from "lucide-react";
import { useContext, useEffect, useState } from "react";
import { AccountRevision } from "../../component";
import styles from "../../controls/CollectionPage.module.css";
import { FileGroup } from "../../controls/FileGroup";
import { searchText } from "../../controls/searchText";
import type { LichessStudy } from "../../generated/LichessStudy";
import { ask, errorText } from "../../ipc";
import page from "./Library.module.css";

const { button, line, refusal } = styles;
const {
  library,
  groups,
  open,
  studySearch,
  studyTools,
  studyList,
  studyResult,
} = page;

/** An import that chose its place by itself, so the player has to hear where it went. */
export type StudyImport = { name: string } & (
  | { kind: "Importing" }
  | { kind: "Saved"; path: string; games: number }
  | { kind: "Failed"; message: string }
);

type Props = {
  busy: boolean;
  latest: StudyImport | null;
  onImport: (account: string, study: LichessStudy) => void;
  onChoosePlace: (account: string, study: LichessStudy) => void;
  onOpen: (path: string) => void;
};

export function useLichessStudies({
  active,
  ...props
}: Props & { active: boolean }) {
  const [account, setAccount] = useState<
    { name: string } | { error: string }
  >();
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
        if (pending) timer = setTimeout(read, 500);
        else if (name) setAccount({ name });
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
  return (
    <div className={`${library} ${groups}`}>
      <StudyGroup key={account.name} name={account.name} {...props} />
    </div>
  );
}

type Listing =
  | { kind: "Loading" }
  | { kind: "Error"; message: string }
  | { kind: "Ready"; studies: LichessStudy[] };

function LatestImport({
  latest,
  onOpen,
}: {
  latest: StudyImport;
  onOpen: (path: string) => void;
}) {
  const [failure, setFailure] = useState<string>();
  if (latest.kind === "Importing")
    return <p className={line}>Importing “{latest.name}”…</p>;
  if (latest.kind === "Failed")
    return (
      <p className={refusal}>
        “{latest.name}” was not imported. {latest.message}
      </p>
    );
  const { name, games, path } = latest;
  return (
    <div className={studyResult}>
      <p>
        Imported {games.toLocaleString("en")} {games === 1 ? "game" : "games"}{" "}
        from “{name}”. Saved as
        <bdi>{path}</bdi>
      </p>
      <button type="button" className={button} onClick={() => onOpen(path)}>
        Open database
      </button>
      <button
        type="button"
        className={button}
        onClick={async () => {
          setFailure(undefined);
          try {
            await ask({ type: "RevealDatabase", path });
          } catch (cause) {
            setFailure(errorText(cause));
          }
        }}
      >
        Show in folder
      </button>
      {failure && (
        <p className={refusal} role="alert">
          {failure}
        </p>
      )}
    </div>
  );
}

function StudyGroup({
  name,
  busy,
  latest,
  onImport,
  onChoosePlace,
  onOpen,
}: Props & { name: string }) {
  const [listing, setListing] = useState<Listing>();
  const [title, setTitle] = useState("");
  async function load() {
    setListing({ kind: "Loading" });
    try {
      const { studies } = await ask({ type: "ListLichessStudies", name });
      setListing({ kind: "Ready", studies });
    } catch (cause) {
      setListing({ kind: "Error", message: errorText(cause) });
    }
  }
  const term = searchText(title.trim());
  const visible =
    listing?.kind === "Ready"
      ? listing.studies.filter((study) => {
          return searchText(study.name).includes(term);
        })
      : null;
  return (
    <FileGroup
      label="My Lichess Studies"
      count={visible?.length ?? null}
      onExpand={() => {
        if (!listing) void load();
      }}
      tools={
        <div className={studyTools}>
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
            disabled={busy || listing?.kind === "Loading"}
            onClick={() => void load()}
          >
            <RefreshCw aria-hidden="true" />
            Refresh
          </button>
        </div>
      }
    >
      {listing?.kind === "Loading" && (
        <p className={line} role="status">
          Loading studies…
        </p>
      )}
      {listing?.kind === "Error" && (
        <p className={refusal} role="status">
          {listing.message}
        </p>
      )}
      <div role="status">
        {latest && (
          <LatestImport key={latest.kind} latest={latest} onOpen={onOpen} />
        )}
      </div>
      {visible && (
        <>
          <p className={line} role="status">
            {visible.length
              ? "Import saves all chapters of a study as a database with the study's name."
              : term
                ? "No matching studies."
                : "You have no studies on Lichess."}
          </p>
          <StudyList
            studies={visible}
            busy={busy}
            onImport={(study) => onImport(name, study)}
            onChoosePlace={(study) => onChoosePlace(name, study)}
          />
        </>
      )}
    </FileGroup>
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
              className={open}
              aria-label={`Import ${label}`}
              title={`Import ${label} into your library`}
              disabled={busy}
              onClick={() => onImport(study)}
            >
              <Download aria-hidden="true" />
              <span>
                {name}
                {duplicate && <small>{id}</small>}
              </span>
              <small>Import</small>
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
