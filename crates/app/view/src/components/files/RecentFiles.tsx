import { ArrowRight, FileText, FolderInput } from "lucide-react";
import { useEffect, useState } from "react";
import type { CollectionEntry } from "../../generated/CollectionEntry";
import { ask, errorText } from "../../ipc";
import styles from "./RecentFiles.module.css";

const { recent, path, empty } = styles;
const readers = new Set<() => void>();

// Home can already be visible when a file finishes opening on Files.
export function fileWasOpened() {
  for (const read of readers) read();
}

type Props = {
  onOpen: (entry: CollectionEntry, background?: boolean) => void;
};

export function RecentFiles({ onOpen }: Props) {
  const [files, setFiles] = useState<CollectionEntry[] | string>();
  useEffect(() => {
    let latest = 0;
    const read = async () => {
      const request = ++latest;
      const result = await ask({ type: "GetRecentFiles" }).then(
        ({ entries }) => entries,
        errorText,
      );
      if (request === latest) setFiles(result);
    };
    readers.add(read);
    void read();
    return () => {
      ++latest;
      readers.delete(read);
    };
  }, []);

  return (
    <div>
      <section className={recent} aria-label="Recent files">
        <h2>Recent files</h2>
        {typeof files === "string" ? (
          <p role="alert">{files}</p>
        ) : files?.length === 0 ? (
          <div className={empty}>
            <FolderInput aria-hidden="true" />
            <p>No recent files yet.</p>
            <span>Drop a PGN anywhere in this window to open it.</span>
          </div>
        ) : files ? (
          <ol>
            {files.map((entry) => (
              <li key={entry.path}>
                <button
                  type="button"
                  title={entry.path}
                  onClick={() => onOpen(entry)}
                  onMouseDown={(event) => {
                    if (event.button === 1) event.preventDefault();
                  }}
                  onAuxClick={(event) => {
                    if (event.button === 1) onOpen(entry, true);
                  }}
                >
                  <FileText aria-hidden="true" />
                  <div>
                    <span>{entry.name}</span>
                    <span className={path}>{entry.path}</span>
                  </div>
                  <ArrowRight aria-hidden="true" />
                </button>
              </li>
            ))}
          </ol>
        ) : null}
      </section>
    </div>
  );
}
