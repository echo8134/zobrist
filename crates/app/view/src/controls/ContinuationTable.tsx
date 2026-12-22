import type { DatabaseMoveStats } from "../generated/DatabaseMoveStats";
import type { ExplorerCounts } from "../generated/ExplorerCounts";
import styles from "./ContinuationTable.module.css";

const { moves: table, frequency, track } = styles;

type Move = { san: string; play: (() => void) | null };
type Props =
  | { moves: (Move & DatabaseMoveStats)[]; showGames: (san: string) => void }
  | { moves: (Move & ExplorerCounts)[]; total: number };

const compact = new Intl.NumberFormat("en", {
  notation: "compact",
  maximumFractionDigits: 1,
});

function count(value: number) {
  return value >= 1_000_000
    ? compact.format(value)
    : value.toLocaleString("en");
}

export function ContinuationTable(props: Props) {
  const { moves } = props;
  const showGames = "showGames" in props ? props.showGames : undefined;
  const total =
    "total" in props
      ? props.total
      : moves.reduce((sum, move) => sum + move.games, 0);
  const counts = moves.map(({ games }) =>
    showGames ? games.toLocaleString("en") : count(games),
  );
  const width = Math.max(...counts.map((text) => text.length));

  const columns = { gridTemplateColumns: `minmax(0, 1fr) ${width}ch` };

  return (
    <table
      className={table}
      aria-label="Moves played"
      data-counts={!showGames || undefined}
    >
      {showGames && (
        <caption>
          {total.toLocaleString("en")} {total === 1 ? "game" : "games"} with a
          next move
          <span>
            {moves.length} {moves.length === 1 ? "move" : "moves"}
          </span>
        </caption>
      )}
      <thead>
        <tr>
          <th scope="col">Move</th>
          <th
            scope="col"
            title={
              showGames
                ? "Share of games with a next move"
                : "Share of games at this position"
            }
          >
            Games
          </th>
          {showGames ? (
            <th
              scope="col"
              title="White wins plus half the draws, divided by finished games"
              aria-label="White score"
            >
              White score
            </th>
          ) : (
            <th scope="col">White</th>
          )}
          <th scope="col">Draws</th>
          {!showGames && <th scope="col">Black</th>}
        </tr>
      </thead>
      <tbody>
        {moves.map((move, index) => {
          const { san, games, play } = move;
          const share = (games * 100) / total;
          const bar = (
            <>
              <span className={track} aria-hidden="true">
                <span style={{ width: `${share}%` }} />
              </span>
              {counts[index]}
            </>
          );
          return (
            <tr key={san} onClick={showGames ? undefined : (play ?? undefined)}>
              <td>
                <button
                  type="button"
                  aria-label={`Play ${san}`}
                  aria-description={
                    "white" in move
                      ? `${games} games, ${move.white} white wins, ${move.draws} draws, ${move.black} black wins`
                      : undefined
                  }
                  title={`Play ${san}`}
                  disabled={!play}
                  onClick={showGames ? (play ?? undefined) : undefined}
                >
                  {san}
                </button>
              </td>
              <td
                title={
                  showGames
                    ? `${share.toFixed(1)}% of games with a next move`
                    : games.toLocaleString("en")
                }
              >
                {showGames ? (
                  <button
                    type="button"
                    aria-label={`Games after ${san}`}
                    title={`Show games after ${san}`}
                    onClick={() => showGames(san)}
                    className={frequency}
                    style={columns}
                  >
                    {bar}
                  </button>
                ) : (
                  <span className={frequency} style={columns}>
                    {bar}
                  </span>
                )}
              </td>
              {"whiteScore" in move ? (
                <>
                  <td>{move.whiteScore ?? "–"}</td>
                  <td>{move.draws ?? "–"}</td>
                </>
              ) : (
                (["white", "draws", "black"] as const).map((outcome) => (
                  <td key={outcome} title={move[outcome].toLocaleString("en")}>
                    {count(move[outcome])}
                  </td>
                ))
              )}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
