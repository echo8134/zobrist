import {
  ChevronDown,
  ClipboardPaste,
  CloudDownload,
  Database,
  FilePlus2,
  Files,
  FileText,
  Folder,
  FolderOpen,
  FolderSymlink,
  Grid2X2Plus,
  History,
  Link2,
  Search,
  Star,
} from "lucide-react";
import { useId, useRef, useState } from "react";
import { type FileKind, type FileListing, fileKinds } from "../component";
import { Menu, type MenuEntries } from "../controls/Menu";
import { ask, errorText } from "../ipc";
import styles from "./FilesToolbar.module.css";

const {
  bar,
  trigger,
  primary,
  divider,
  field,
  popup,
  number,
  folderError: notice,
  downloads,
  close,
} = styles;
const icons = {
  "All files": Files,
  Favorites: Star,
  Databases: Database,
  "PGN files": FileText,
  Folders: Folder,
};

export type Panel = "paste" | "link" | "recent";

export function FilesToolbar({
  databases,
  pgn,
  kind,
  filter,
  search,
  query,
  show,
  setup,
}: {
  databases: FileListing;
  pgn: FileListing;
  kind: FileKind;
  filter: (kind: FileKind) => void;
  search: string;
  query: (value: string) => void;
  show: (panel: Panel) => void;
  setup: () => void;
}) {
  const titles = useRef<HTMLDivElement>(null);
  const searchButton = useRef<HTMLButtonElement>(null);
  const searchId = useId();
  const downloadButton = useRef<HTMLButtonElement>(null);
  const downloadDialog = useRef<HTMLDialogElement>(null);
  const downloadTitle = useId();
  const [expanded, setExpanded] = useState(!!search);
  const [folderError, setFolderError] = useState("");
  const [menu, setMenu] = useState<string>();
  const reveal = (action: () => void) => () => {
    searchButton.current?.closest("main")?.scrollTo(0, 0);
    action();
  };
  const open: MenuEntries = [
    {
      name: "Open file…",
      icon: FolderOpen,
      disabled: databases.busy,
      run: reveal(databases.open),
    },
    {
      name: "Open folder…",
      icon: Folder,
      disabled: pgn.busy,
      run: reveal(pgn.open),
    },
    { separator: "board" },
    {
      name: "Paste PGN…",
      icon: ClipboardPaste,
      disabled: false,
      run: reveal(() => show("paste")),
    },
    {
      name: "Open Lichess link…",
      icon: Link2,
      disabled: false,
      run: reveal(() => show("link")),
    },
    {
      name: "Recent files & boards",
      icon: History,
      disabled: false,
      run: reveal(() => show("recent")),
    },
  ];
  const create: MenuEntries = [
    {
      name: "New database…",
      icon: Database,
      disabled: databases.busy,
      run: reveal(databases.create),
    },
    {
      name: "New PGN…",
      icon: FilePlus2,
      disabled: pgn.busy,
      run: reveal(pgn.create),
    },
    {
      name: "Set up position…",
      icon: Grid2X2Plus,
      disabled: false,
      run: setup,
    },
  ];
  const kinds: MenuEntries = fileKinds.map((name) => ({
    name,
    icon: icons[name],
    checked: name === kind,
    disabled: false,
    run: reveal(() => filter(name)),
  }));

  function dropdown(label: string, entries: MenuEntries, count?: number) {
    const current = label === menu;
    return (
      <div className={popup} ref={current ? titles : undefined}>
        <button
          type="button"
          className={label === "Open" ? `${trigger} ${primary}` : trigger}
          aria-haspopup="menu"
          aria-expanded={current}
          onClick={() => setMenu(current ? undefined : label)}
        >
          {label === "Open" && <FolderOpen aria-hidden="true" />}
          {label}
          {count !== undefined && <span className={number}>{count}</span>}
          <ChevronDown aria-hidden="true" />
        </button>
        {current && (
          <Menu
            name={label}
            entries={entries}
            placement={{ titles }}
            onClose={(reason) => {
              if (reason === "dismiss")
                titles.current
                  ?.querySelector<HTMLButtonElement>(
                    'button[aria-expanded="true"][aria-haspopup]',
                  )
                  ?.focus();
              // A click on another trigger opens its menu before this one hears that click.
              setMenu((open) => (open === label ? undefined : open));
            }}
          />
        )}
      </div>
    );
  }
  function closeSearch() {
    query("");
    setExpanded(false);
    searchButton.current?.focus();
  }
  return (
    <div
      role="toolbar"
      aria-label="Files"
      className={bar}
      data-searching={expanded}
    >
      {dropdown("Open", open)}
      {dropdown("New", create)}
      <span className={divider} />
      <search
        onBlur={(event) => {
          if (!search && !event.currentTarget.contains(event.relatedTarget))
            setExpanded(false);
        }}
      >
        <div className={field}>
          <button
            type="button"
            ref={searchButton}
            aria-label="Search files"
            title="Search files"
            aria-expanded={expanded}
            aria-controls={expanded ? searchId : undefined}
            className={trigger}
            onClick={() => (expanded ? closeSearch() : setExpanded(true))}
          >
            <Search aria-hidden="true" />
          </button>
          {expanded && (
            <input
              id={searchId}
              type="search"
              aria-label="Search files"
              placeholder="Search files"
              autoComplete="off"
              ref={focusSearch}
              value={search}
              onChange={(event) => query(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  closeSearch();
                }
              }}
            />
          )}
        </div>
        {dropdown(kind, kinds, databases.count + pgn.count)}
      </search>
      <button
        type="button"
        aria-label="Open library folder"
        title="Open library folder"
        className={trigger}
        onClick={async () => {
          setFolderError("");
          try {
            await ask({ type: "LocalLibrary", action: { Open: null } });
          } catch (error) {
            setFolderError(errorText(error));
          }
        }}
      >
        <FolderSymlink aria-hidden="true" />
      </button>
      <button
        type="button"
        aria-label="Download databases"
        title="Download databases"
        aria-haspopup="dialog"
        className={trigger}
        ref={downloadButton}
        onClick={() => downloadDialog.current?.showModal()}
      >
        <CloudDownload aria-hidden="true" />
      </button>
      <dialog
        className={downloads}
        data-block-file-drop=""
        aria-labelledby={downloadTitle}
        ref={downloadDialog}
        onClose={() => downloadButton.current?.focus()}
      >
        <h2 id={downloadTitle}>Download databases</h2>
        <p>
          Database downloads are coming soon. You'll be able to save a database
          to your local library.
        </p>
        <form method="dialog">
          <button type="submit" className={close}>
            Close
          </button>
        </form>
      </dialog>
      {folderError && (
        <button
          type="button"
          className={notice}
          onClick={() => setFolderError("")}
        >
          <span role="alert">{folderError}</span> ×
        </button>
      )}
    </div>
  );
}

function focusSearch(field: HTMLInputElement | null) {
  field?.focus();
}
