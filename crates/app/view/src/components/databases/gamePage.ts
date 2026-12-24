import { useEffect, useRef, useState } from "react";
import type { DatabaseGameQuery } from "../../generated/DatabaseGameQuery";
import type { Response } from "../../generated/Response";
import { ask, errorText } from "../../ipc";

export type GamePage = Extract<Response, { type: "ListDatabaseGames" }>;

/** The latest answer for a database: a page of its games or why there is none. */
export function useGamePage(
  path: string,
  query: DatabaseGameQuery,
  refresh: number,
) {
  const [answer, setAnswer] = useState<{
    path: string;
    query: DatabaseGameQuery;
    refresh: number;
    page: GamePage | string;
  } | null>(null);
  const pending = useRef(Promise.resolve());

  useEffect(() => {
    let current = true;
    // A slower collection scan may outlive several keystrokes. Only start the latest waiting scan.
    pending.current = pending.current.then(async () => {
      if (!current) return;
      try {
        const page = await ask({ type: "ListDatabaseGames", path, query });
        if (current) setAnswer({ path, query, refresh, page });
      } catch (error) {
        if (current)
          setAnswer({ path, query, refresh, page: errorText(error) });
      }
    });
    return () => {
      current = false;
    };
  }, [path, query, refresh]);
  return answer;
}
