import {
  createContext,
  type ReactNode,
  use,
  useEffect,
  useMemo,
  useState,
} from "react";
import { type App, LibraryRevision } from "../component";
import type { CitedGame } from "../generated/CitedGame";
import { ask, errorText } from "../ipc";
import styles from "./Notation.module.css";

const { citation, problem } = styles;

export const CitedGames = createContext<{
  games: readonly CitedGame[];
  open: (number: number) => Promise<void>;
}>({ games: [], open: async () => {} });

/** Makes the citations in the comments inside lead to the games of Reference Games. */
export function CitationLinks({
  app,
  children,
}: {
  app: App;
  children: ReactNode;
}) {
  const library = use(LibraryRevision);
  const [cited, setCited] = useState<{
    path: string | null;
    games: CitedGame[];
  }>();
  // The database may have new games after each change of the library.
  useEffect(() => {
    let current = true;
    ask({ type: "ListCitations" }).then(
      (answer) => current && setCited(answer),
      // A comment without a link still names its game.
      () => current && setCited(undefined),
    );
    return () => {
      current = false;
    };
  }, [library]);
  const value = useMemo(() => {
    const { path, games = [] } = cited ?? {};
    return {
      games,
      async open(number: number) {
        if (!path) return;
        const { answer } = await ask({
          type: "OpenDatabaseGame",
          path,
          number,
        });
        if (answer.type === "Refusal")
          throw new Error(answer.system ?? "The cited game cannot be opened.");
        app.openOnBoard({ ...answer, databaseTarget: { path, number } });
      },
    };
  }, [cited, app]);
  return <CitedGames value={value}>{children}</CitedGames>;
}

function Citation({ citation: name, number }: CitedGame) {
  const { open } = use(CitedGames);
  const [failure, setFailure] = useState("");
  return (
    <>
      <button
        type="button"
        className={citation}
        title="Open the cited game"
        onClick={() => {
          setFailure("");
          open(number).catch((cause: unknown) => setFailure(errorText(cause)));
        }}
        onDoubleClick={(event) => event.stopPropagation()}
      >
        {name}
      </button>
      {failure && (
        <span className={problem} role="alert">
          {failure}
        </span>
      )}
    </>
  );
}

/** The text of a comment, in which every citation of a known game is a link. */
export function CommentText({ text }: { text: string }): ReactNode {
  const { games } = use(CitedGames);
  // One citation can begin like another. Of two games with the same one, the later one counts.
  const [first, ...others] = games.filter(({ citation }) =>
    text.includes(citation),
  );
  if (!first) return text;
  const cited = others.reduce(
    (best, game) => (game.citation.length < best.citation.length ? best : game),
    first,
  );
  const start = text.indexOf(cited.citation);
  return (
    <>
      <CommentText text={text.slice(0, start)} />
      <Citation {...cited} />
      <CommentText text={text.slice(start + cited.citation.length)} />
    </>
  );
}
