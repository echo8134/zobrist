import { useEffect, useState } from "react";
import type { Game } from "../component";
import { ContinuationTable } from "../controls/ContinuationTable";
import type { DatabaseEntry } from "../generated/DatabaseEntry";
import type { DatabaseGameTarget } from "../generated/DatabaseGameTarget";
import type { DatabasePositionAnswer } from "../generated/DatabasePositionAnswer";
import { ask, errorText } from "../ipc";
import { titleOf } from "./Databases";
import { GameRows, PageTurner } from "./GameRows";
import styles from "./Phone.module.css";

const { found, source, text, refusal } = styles;

/** The moves and the games of a database in the position on the board. */
export function PositionSearch({
  game,
  databases,
  path,
  choose,
  open,
}: {
  game: Game;
  databases: readonly DatabaseEntry[] | undefined;
  /** The database that the player chose last. */
  path: string | undefined;
  choose: (path: string) => void;
  open: (target: DatabaseGameTarget) => void;
}) {
  const chosen = databases?.find((entry) => entry.path === path);
  const database = chosen ?? databases?.[0];
  if (!database)
    return (
      <p className={text} role="status">
        {databases
          ? "There are no databases yet. Import a PGN file under Databases."
          : "Loading databases…"}
      </p>
    );
  return (
    <div className={found}>
      <select
        className={source}
        aria-label="Database to search"
        value={database.path}
        onChange={(event) => choose(event.target.value)}
      >
        {databases?.map((entry) => (
          <option key={entry.path} value={entry.path}>
            {titleOf(entry.name)}
          </option>
        ))}
      </select>
      <Matches
        key={JSON.stringify([
          database.path,
          game.id,
          game.picture.revision,
          game.picture.place,
        ])}
        game={game}
        path={database.path}
        open={open}
      />
    </div>
  );
}

function Matches({
  game,
  path,
  open,
}: {
  game: Game;
  path: string;
  open: (target: DatabaseGameTarget) => void;
}) {
  const {
    id,
    picture: { revision, fen },
  } = game;
  const [page, setPage] = useState(1);
  /** Only the games that go on with this move. */
  const [san, setSan] = useState<string | null>(null);
  const [answer, setAnswer] = useState<DatabasePositionAnswer>();
  const [problem, setProblem] = useState<string>();
  useEffect(() => {
    let current = true;
    const query = { game: id, revision, path, san, page };
    ask({ type: "SearchDatabasePosition", ...query })
      .then(
        ({ answer }) => answer,
        (error): DatabasePositionAnswer => ({
          type: "Refused",
          reason: errorText(error),
        }),
      )
      .then((next) => {
        if (current) setAnswer(next);
      });
    return () => {
      current = false;
    };
  }, [id, revision, path, san, page]);
  if (!answer)
    return (
      <p className={text} role="status">
        Searching…
      </p>
    );
  if (answer.type === "Refused")
    return (
      <p className={`${text} ${refusal}`} role="alert">
        {answer.reason}
      </p>
    );
  if (answer.total === 0)
    return (
      <p className={text} role="status">
        No game reaches this position.
      </p>
    );
  const only = (move: string | null) => {
    setSan(move);
    setPage(1);
  };
  return (
    <>
      {problem && (
        <p className={`${text} ${refusal}`} role="alert">
          {problem}
        </p>
      )}
      {answer.moves.length > 0 && (
        <ContinuationTable
          moves={answer.moves.map(({ play, ...move }) => ({
            ...move,
            play:
              play &&
              (() => {
                game
                  .edit({ type: "PlayMove", ...play })
                  .catch((error) => setProblem(errorText(error)));
              }),
          }))}
          showGames={only}
        />
      )}
      {san && (
        <p className={text}>
          Games with {san}{" "}
          <button
            type="button"
            className="actionButton"
            onClick={() => only(null)}
          >
            All games
          </button>
        </p>
      )}
      <GameRows
        rows={answer.rows}
        open={({ number, ply }) =>
          open({ path, number, ply, expectedFen: fen })
        }
      />
      <PageTurner page={page} total={answer.total} turn={setPage} />
    </>
  );
}
