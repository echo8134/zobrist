import { BookOpen, FileText, type LucideIcon } from "lucide-react";
import { useEffect, useState } from "react";
import type { ImportPlace } from "../component";
import type { LibraryAction } from "../generated/LibraryAction";
import type { LibraryResult } from "../generated/LibraryResult";
import { ask, errorText } from "../ipc";
import styles from "./ImportPage.module.css";
import type { Listed } from "./PageArea";

const { page, places: placeList, content, folder, refusal } = styles;

const places: { name: ImportPlace; detail: string; icon: LucideIcon }[] = [
  { name: "Lichess", detail: "Your studies", icon: BookOpen },
  { name: "PGN file", detail: "Also .zip and .zst", icon: FileText },
];

/** Every way to bring games in, by the place that they come from. */
export function ImportPage({
  pages,
  active,
}: {
  pages: readonly Listed[];
  active: boolean;
}) {
  const [chosen, choose] = useState<ImportPlace>("Lichess");
  return (
    <div className={page}>
      <ul className={placeList} aria-label="Import from">
        {places.map(({ name, detail, icon: Icon }) => (
          <li key={name}>
            <button
              type="button"
              aria-current={name === chosen ? "true" : undefined}
              onClick={() => choose(name)}
            >
              <Icon aria-hidden="true" />
              <span>
                {name}
                <small>{detail}</small>
              </span>
            </button>
          </li>
        ))}
      </ul>
      <div className={content}>
        {/* A hidden place stays mounted, so its list and its choice outlast a look at another. */}
        {places.map(({ name: place }) => (
          <div key={place} hidden={place !== chosen}>
            {pages.map(({ component: { name, imports }, app }) => {
              const Source = imports?.[place];
              return Source && <Source key={name} app={app} active={active} />;
            })}
          </div>
        ))}
        <DatabaseFolder active={active} />
      </div>
    </div>
  );
}

/** Where a database goes when the player is not asked for a place. */
function DatabaseFolder({ active }: { active: boolean }) {
  const [location, setLocation] =
    useState<Extract<LibraryResult, { type: "Location" }>>();
  const [problem, setProblem] = useState("");
  async function run(action: LibraryAction) {
    setProblem("");
    try {
      const { result } = await ask({ type: "LocalLibrary", action });
      if (result.type === "Location") setLocation(result);
    } catch (cause) {
      setProblem(errorText(cause));
    }
  }
  useEffect(() => {
    if (active) void run("Location");
  }, [active]);
  if (!location) return problem && <p className={refusal}>{problem}</p>;
  // Without a usable library the databases go beside the app's own data.
  const library = location.warning === null ? location.folder : null;
  return (
    <footer className={folder}>
      <p>
        New databases go to the folder Databases in{" "}
        <bdi>{library ?? location.data}</bdi>
      </p>
      <button
        type="button"
        className="actionButton"
        onClick={() => void run("Choose")}
      >
        Change…
      </button>
      <button
        type="button"
        className="actionButton"
        onClick={() =>
          void run(library === null ? "OpenData" : { Open: "Databases" })
        }
      >
        Open folder
      </button>
      {(problem || location.warning) && (
        <p role="alert" className={refusal}>
          {problem || location.warning}
        </p>
      )}
    </footer>
  );
}
