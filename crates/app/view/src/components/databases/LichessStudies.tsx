import { Download, RefreshCw } from "lucide-react";
import { useContext, useEffect, useState } from "react";
import { AccountRevision } from "../../component";
import styles from "../../controls/CollectionPage.module.css";
import { FileGroup } from "../../controls/FileGroup";
import { searchText } from "../../controls/searchText";
import type { LichessStudy } from "../../generated/LichessStudy";
import { ask, errorText } from "../../ipc";
import page from "./Library.module.css";

const { button, line, refusal } = styles;
const { library, groups, open, studySearch, studyTools } = page;
const shortList = 10;

type Props = {
  search: string;
  busy: boolean;
  onImport: (name: string, id: string) => void;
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

function StudyGroup({
  name,
  search,
  busy,
  onImport,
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
  const term = searchText(search.trim());
  const titleTerm = searchText(title.trim());
  const visible =
    listing?.kind === "Ready"
      ? listing.studies.filter((study) => {
          const name = searchText(study.name);
          return name.includes(term) && name.includes(titleTerm);
        })
      : null;
  const limit = term || titleTerm ? undefined : shortList;
  return (
    <FileGroup
      label="My Lichess Studies"
      count={visible?.length ?? null}
      searching={!!term && !!listing}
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
      {visible && (
        <>
          <p className={line} role="status">
            {visible.length
              ? "Choose a study to import all chapters into a new database."
              : term || titleTerm
                ? "No matching studies."
                : "You have no studies on Lichess."}
            {limit !== undefined &&
              visible.length > limit &&
              ` Showing ${limit} of ${visible.length} studies. Search titles to find the others.`}
          </p>
          <StudyList
            studies={visible}
            limit={limit}
            busy={busy}
            onImport={(id) => onImport(name, id)}
          />
        </>
      )}
    </FileGroup>
  );
}

export function StudyList({
  studies,
  limit,
  busy,
  onImport,
}: {
  studies: LichessStudy[];
  limit?: number | undefined;
  busy: boolean;
  onImport: (id: string) => void;
}) {
  const names = new Map<string, number>();
  for (const { name } of studies) names.set(name, (names.get(name) ?? 0) + 1);
  return (
    <ul>
      {studies.slice(0, limit).map(({ name, id }) => {
        const duplicate = (names.get(name) ?? 0) > 1;
        const label = duplicate ? `Import ${name} (${id})` : `Import ${name}`;
        return (
          <li key={id}>
            <button
              type="button"
              className={open}
              aria-label={label}
              title={`${label}…`}
              disabled={busy}
              onClick={() => onImport(id)}
            >
              <Download aria-hidden="true" />
              <span>
                {name}
                {duplicate && <small>{id}</small>}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
