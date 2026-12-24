import { FolderOpen } from "lucide-react";
import { useEffect, useState } from "react";
import type { TablebaseFiles } from "../generated/TablebaseFiles";
import type { TablebaseFilesAction } from "../generated/TablebaseFilesAction";
import { ask, errorText } from "../ipc";
import styles from "./PageArea.module.css";

const { library, folderPath, folderRow } = styles;

export function TablebaseSettings({ onChange }: { onChange: () => void }) {
  const [files, setFiles] = useState<TablebaseFiles>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let current = true;
    void ask({ type: "TablebaseFiles", action: "Inspect" }).then(
      (answer) => {
        if (current) setFiles(answer.files);
      },
      (reason) => {
        if (current) setError(errorText(reason));
      },
    );
    return () => {
      current = false;
    };
  }, []);

  async function run(action: TablebaseFilesAction) {
    setBusy(true);
    setError("");
    try {
      setFiles((await ask({ type: "TablebaseFiles", action })).files);
      onChange();
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={library} aria-label="Endgame tablebases">
      <h2>Endgame tablebases</h2>
      <p>
        Syzygy files on this computer give perfect endgame results without a
        connection. The tablebase tile and your local engines use them. An
        engine with a SyzygyPath of its own keeps it.
      </p>
      <fieldset disabled={busy || (!files && !error)}>
        <div className={folderPath}>
          {files?.folder ?? "Choose the folder with your .rtbw and .rtbz files"}
        </div>
        {files && files.files > 0 && (
          <p>
            {files.files.toLocaleString("en")}{" "}
            {files.files === 1 ? "file" : "files"} · endgames with up to{" "}
            {files.maxPieces} pieces
          </p>
        )}
        <div className={folderRow}>
          <button
            type="button"
            className="actionButton"
            onClick={() => run("Choose")}
          >
            <FolderOpen aria-hidden="true" />
            Choose folder…
          </button>
          {files?.folder && (
            <button
              type="button"
              className="actionButton"
              onClick={() => run("Forget")}
            >
              Stop using these files
            </button>
          )}
        </div>
      </fieldset>
      {files?.warning && <p role="alert">{files.warning}</p>}
      {error && <p role="alert">{error}</p>}
      <p>
        All endgames with up to 5 pieces take about 1 GB, and those with 6
        pieces another 160 GB. For positions without a file, the tile can ask
        Lichess.
      </p>
    </section>
  );
}
