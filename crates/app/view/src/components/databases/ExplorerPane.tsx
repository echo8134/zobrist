import { useEffect, useRef, useState } from "react";
import type { Game } from "../../component";
import continuations from "../../controls/ContinuationTable.module.css";
import type { ExplorerAnswer } from "../../generated/ExplorerAnswer";
import type { ExplorerCounts } from "../../generated/ExplorerCounts";
import type { ExplorerDatabase } from "../../generated/ExplorerDatabase";
import { errorText } from "../../ipc";
import styles from "./DatabasePane.module.css";
import { explore } from "./positionSearch";

const { moves } = continuations;
const { panel, heading, message, refusal, content } = styles;

export const explorerSources = [
  "Masters",
  "Online",
] as const satisfies readonly ExplorerDatabase[];

export function ExplorerPane({
  game,
  source,
  select,
}: {
  game: Game;
  source: ExplorerDatabase;
  select: (source: ExplorerDatabase) => void;
}) {
  return (
    <section className={panel} aria-label={`Lichess ${source}`}>
      <div className={heading}>
        <select
          aria-label="Lichess database"
          title="Look up this board's position on Lichess"
          value={source}
          onChange={(event) => {
            const next = explorerSources.find(
              (entry) => entry === event.target.value,
            );
            if (next) select(next);
          }}
        >
          {explorerSources.map((entry) => (
            <option key={entry} value={entry}>
              Lichess {entry}
            </option>
          ))}
        </select>
      </div>
      <ExplorerResults
        key={JSON.stringify([game.id, game.picture.revision, source])}
        game={game}
        source={source}
      />
    </section>
  );
}

function ExplorerResults({
  game,
  source,
}: {
  game: Game;
  source: ExplorerDatabase;
}) {
  const {
    id,
    picture: { revision },
  } = game;
  const waiting = useRef<HTMLParagraphElement>(null);
  const [answer, setAnswer] = useState<ExplorerAnswer>();
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState("");

  useEffect(
    () =>
      explore(
        { game: id, revision, source },
        setAnswer,
        // A closing tile stays mounted and inert until its fade ends.
        () => waiting.current?.closest("section[inert]") === null,
      ),
    [id, revision, source, attempt],
  );

  if (!answer)
    return (
      <p ref={waiting} className={message} role="status">
        Looking up this position…
      </p>
    );
  if (answer.type === "Refused")
    return (
      <p className={refusal} role="alert">
        {answer.reason}{" "}
        <button
          type="button"
          onClick={() => {
            setAnswer(undefined);
            setAttempt(attempt + 1);
          }}
        >
          Retry
        </button>
      </p>
    );
  if (!answer.counts.games)
    return (
      <p className={message} role="status">
        No games match this position.
      </p>
    );

  return (
    <div className={content}>
      {error && (
        <p className={refusal} role="alert">
          {error}
        </p>
      )}
      <table className={moves} data-explorer aria-label="Lichess continuations">
        <caption>
          {answer.counts.games.toLocaleString("en")}{" "}
          {answer.counts.games === 1 ? "game" : "games"}
          <span>
            {answer.moves.length ? "Most played moves" : "No continuations"}
          </span>
        </caption>
        <thead>
          <tr>
            <th scope="col">Move</th>
            <th scope="col">Games</th>
            <th scope="col" aria-label="White wins" title="White wins">
              1–0
            </th>
            <th scope="col" aria-label="Draws" title="Draws">
              ½–½
            </th>
            <th scope="col" aria-label="Black wins" title="Black wins">
              0–1
            </th>
          </tr>
        </thead>
        <tbody>
          {answer.moves.map(({ san, play, counts }) => (
            <tr key={san}>
              <td>
                <button
                  type="button"
                  aria-label={`Play ${san}`}
                  onClick={() => {
                    setError("");
                    void game
                      .edit({ type: "PlayMove", revision, ...play })
                      .catch((reason) => setError(errorText(reason)));
                  }}
                >
                  {san}
                </button>
              </td>
              <td
                style={{
                  backgroundSize: `${(counts.games * 100) / answer.counts.games}% 65%`,
                }}
                title={`${((counts.games * 100) / answer.counts.games).toFixed(1)}% of games at this position`}
              >
                {counts.games.toLocaleString("en")}
              </td>
              <Outcomes counts={counts} />
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <td>All</td>
            <td>{answer.counts.games.toLocaleString("en")}</td>
            <Outcomes counts={answer.counts} />
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

function Outcomes({ counts }: { counts: ExplorerCounts }) {
  return (["white", "draws", "black"] as const).map((outcome) => (
    <td key={outcome} title={counts[outcome].toLocaleString("en")}>
      {Math.round((counts[outcome] * 100) / counts.games)}%
    </td>
  ));
}
