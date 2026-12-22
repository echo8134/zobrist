import { use, useEffect, useLayoutEffect, useState } from "react";
import { FaceShown, type Game } from "../../component";
import type { DatabaseEntry } from "../../generated/DatabaseEntry";
import type { DatabasePositionAnswer } from "../../generated/DatabasePositionAnswer";
import { ask, errorText } from "../../ipc";
import styles from "./DatabasePane.module.css";

const { panel, head, line, refusal, moves: movesClass } = styles;

type Source = { revision: number; path: string };
type Found = Source & {
  result: DatabasePositionAnswer | { type: "Failed"; message: string };
};

const count = new Intl.NumberFormat("en-US");

export function followPosition(game: number, show: (found: Found) => void) {
  let wanted: Source | undefined;
  let busy = false;

  async function read() {
    busy = true;
    for (let asked = wanted; asked; asked = wanted) {
      let result: Found["result"];
      try {
        ({ answer: result } = await ask({
          type: "SearchDatabasePosition",
          game,
          ...asked,
        }));
      } catch (cause) {
        result = { type: "Failed", message: errorText(cause) };
      }
      if (wanted === asked) {
        wanted = undefined;
        show({ ...asked, result });
      }
    }
    busy = false;
  }

  return {
    follow(next: Source | undefined) {
      wanted = next;
      if (next && !busy) void read();
    },
  };
}

export function DatabasePane({ game }: { game: Game }) {
  const shown = use(FaceShown);
  const { revision } = game.picture;
  const [catalog, setCatalog] = useState<
    DatabaseEntry[] | { failure: string }
  >();
  const [chosen, setChosen] = useState<string>();
  const [found, setFound] = useState<Found>();
  const [search] = useState(() => followPosition(game.id, setFound));

  useEffect(() => {
    if (!shown) return;
    let current = true;
    ask({ type: "ListDatabases" }).then(
      ({ entries }) => current && setCatalog(entries),
      (cause: unknown) => current && setCatalog({ failure: errorText(cause) }),
    );
    return () => {
      current = false;
    };
  }, [shown]);

  const entries = Array.isArray(catalog) ? catalog : [];
  const path =
    entries.length === 1
      ? entries[0]?.path
      : entries.find((entry) => entry.path === chosen)?.path;

  useLayoutEffect(() => {
    if (!shown || path === undefined) return;
    setFound(undefined);
    search.follow({ revision, path });
    return () => search.follow(undefined);
  }, [search, shown, revision, path]);

  const result =
    found?.revision === revision && found.path === path
      ? found.result
      : undefined;

  return (
    <section className={panel} aria-label="Databases">
      {catalog && !Array.isArray(catalog) && (
        <p className={refusal} role="alert">
          The collections could not be listed. {catalog.failure}
        </p>
      )}
      {Array.isArray(catalog) && catalog.length === 0 && (
        <>
          <h2>Databases</h2>
          <p className={line}>
            No collections yet. Add one on the Databases page.
          </p>
        </>
      )}
      {entries.length > 0 && (
        <div className={head}>
          <select
            aria-label="Collection"
            title={path}
            value={path ?? ""}
            onChange={(event) => setChosen(event.target.value)}
          >
            {path === undefined && (
              <option value="">Choose a collection</option>
            )}
            {entries.map((entry) => (
              <option key={entry.path} value={entry.path} title={entry.path}>
                {entry.name}
              </option>
            ))}
          </select>
          {path !== undefined && result === undefined && (
            <p className={line} role="status">
              Searching…
            </p>
          )}
          {result?.type === "Matches" && (
            <p className={line} role="status">
              {result.total === 0
                ? "No games with this position."
                : `${count.format(result.total)} ${result.total === 1 ? "game" : "games"}`}
            </p>
          )}
        </div>
      )}
      {result?.type === "Refused" && (
        <p className={refusal} role="alert">
          {result.reason}
        </p>
      )}
      {result?.type === "Failed" && (
        <p className={refusal} role="alert">
          The collection could not be searched. {result.message}
        </p>
      )}
      {result?.type === "Matches" && result.moves.length > 0 && (
        <div className={movesClass}>
          <table>
            <thead>
              <tr>
                <th scope="col">Move</th>
                <th scope="col">Games</th>
              </tr>
            </thead>
            <tbody>
              {result.moves.map(({ san, games }) => (
                <tr key={san}>
                  <td>{san}</td>
                  <td aria-label={`Games after ${san}`}>
                    {count.format(games)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
