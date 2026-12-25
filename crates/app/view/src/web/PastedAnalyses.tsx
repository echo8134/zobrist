import { X } from "lucide-react";
import type { PastedGamesProps } from "../board/PastedGames";
import styles from "../board/PastedGames.module.css";
import type { PastedText } from "../board/tabs";
import { IconButton } from "../controls/IconButton";
import { keeperOfBoards } from "./boards";

const { line, refusal } = styles;

/** Every game becomes an analysis, and the list of them reads each one. */
const limit = 100;

/** Above the first game of a pasted text: how many more it holds, and a way to save them all. */
export function PastedAnalyses({
  tab: { game },
  pasted,
  change,
  app,
}: PastedGamesProps) {
  const { games, saved = 0 } = pasted;
  const show = (next: PastedText | undefined) =>
    change({ type: "setPasted", game, pasted: next });

  async function save(text: string) {
    const keeper = keeperOfBoards();
    if (!keeper) return;
    const stopping = new AbortController();
    const stop = () => stopping.abort();
    let reached = saved;
    let path = "";
    show({ kind: "Saving", games, saved, stop });
    const { refused, problem } = await keeper.savePasted(
      game,
      text,
      saved,
      stopping.signal,
      (progress) => {
        reached = progress.saved;
        path = progress.path;
        const { picture } = progress;
        if (picture) change({ type: "drawPicture", game, picture });
        show({ kind: "Saving", games, saved: reached, stop });
      },
    );
    if (path) app.tell("gamesWritten", { path });
    show(
      reached < games
        ? {
            kind: "Offered",
            text,
            games,
            saved: reached,
            ...(refused !== undefined && { problem: refused }),
          }
        : { kind: "Saved", games, path, problem },
    );
  }

  const further = games - 1;
  const count = games.toLocaleString("en");
  const rest = games - saved;
  const saving = pasted.kind === "Saving";
  return (
    <div className={line} role="status">
      <span>
        {pasted.kind === "Saved"
          ? `Saved ${count} games in My analyses.`
          : saved || saving
            ? `${saved} of ${count} games are saved in My analyses.`
            : `The pasted text holds ${further.toLocaleString("en")} more ${further === 1 ? "game" : "games"}.`}
        {games > limit &&
          ` The website saves up to ${limit} pasted games at once.`}
        {pasted.kind === "Saved" && pasted.problem && ` ${pasted.problem}.`}
        {pasted.kind === "Offered" && pasted.problem && (
          <span className={refusal}> {pasted.problem}</span>
        )}
      </span>
      {pasted.kind === "Offered" && games <= limit && (
        <button
          type="button"
          className="actionButton"
          onClick={() => void save(pasted.text)}
        >
          {saved
            ? `Save the other ${rest === 1 ? "game" : rest}`
            : `Save ${further === 1 ? "both" : `all ${count}`} to My analyses`}
        </button>
      )}
      {saving && (
        <button type="button" className="actionButton" onClick={pasted.stop}>
          Stop
        </button>
      )}
      <IconButton
        name="Close message"
        icon={X}
        disabled={saving}
        onClick={() => show(undefined)}
      />
    </div>
  );
}
