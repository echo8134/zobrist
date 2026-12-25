import {
  ChevronDown,
  ClipboardPaste,
  Database,
  Download,
  FilePlus2,
  Folder,
  FolderOpen,
  Grid2X2Plus,
  History,
  Link2,
} from "lucide-react";
import { useRef, useState } from "react";
import type { FileListing } from "../component";
import { Menu, type MenuEntries } from "../controls/Menu";
import styles from "./FilesToolbar.module.css";

const { bar, trigger, primary, popup } = styles;
export type Panel = "paste" | "link" | "recent";

export function FilesToolbar({
  databases,
  pgn,
  show,
  setup,
  importing,
  setImporting,
}: {
  databases: FileListing;
  pgn: FileListing;
  show: (panel: Panel) => void;
  setup: () => void;
  /** The Import page is in place of the files. */
  importing: boolean;
  setImporting: (importing: boolean) => void;
}) {
  const titles = useRef<HTMLDivElement>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<string>();
  const reveal = (action: () => void) => () => {
    toolbar.current?.closest("main")?.scrollTo(0, 0);
    // What an entry shows stands on Files, not on the Import page.
    setImporting(false);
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
  function dropdown(label: string, entries: MenuEntries) {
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
  return (
    <div role="toolbar" aria-label="Files" className={bar} ref={toolbar}>
      {dropdown("Open", open)}
      {dropdown("New", create)}
      <button
        type="button"
        className={trigger}
        aria-pressed={importing}
        onClick={() => {
          toolbar.current?.closest("main")?.scrollTo(0, 0);
          setImporting(!importing);
        }}
      >
        <Download aria-hidden="true" />
        Import
      </button>
    </div>
  );
}
