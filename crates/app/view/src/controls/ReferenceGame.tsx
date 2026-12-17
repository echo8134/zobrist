import type { KeyboardEvent, RefObject } from "react";
import type { DatabasePositionGame } from "../generated/DatabasePositionGame";

type Match = Pick<
  DatabasePositionGame,
  "number" | "ply" | "white" | "black" | "result" | "event"
>;

type Props<Game extends Match> = {
  busy: boolean;
  open: (game: Game) => void;
} & (
  | { game: Game & { year: number | null } }
  | {
      game: Game & { date: string };
      browse: {
        className: string | undefined;
        display: "single" | "pair" | "white";
        selected: boolean;
        focused: RefObject<HTMLButtonElement | null>;
        step: (offset: -1 | 1) => void;
      };
    }
);

export function referenceResult(result: string) {
  return result === "1/2-1/2" ? "½–½" : result;
}

export function ReferenceGame<Game extends Match>(props: Props<Game>) {
  const { game, busy, open } = props;
  const { white, black } = game;
  const players = `${white} – ${black}`;

  function navigate(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.altKey) return;
    if (event.key === "Enter") {
      if (!event.repeat && !busy) open(game);
    } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      const up = event.key === "ArrowUp";
      if ("browse" in props) props.browse.step(up ? -1 : 1);
      else {
        const button = event.currentTarget;
        const next = up
          ? button.previousElementSibling
          : button.nextElementSibling;
        if (next instanceof HTMLButtonElement) next.focus();
      }
    } else return;
    event.preventDefault();
    event.stopPropagation();
  }

  if ("browse" in props) {
    const { className, display, selected, focused } = props.browse;
    return (
      <button
        type="button"
        className={className}
        ref={selected ? focused : undefined}
        tabIndex={selected ? 0 : -1}
        onKeyDown={navigate}
        title={`${players} · ${game.event} · ${props.game.date}`}
        aria-label={`Select ${players}`}
      >
        {display === "single" ? (
          <span>
            {white} - {black}
          </span>
        ) : display === "white" ? (
          white
        ) : (
          players
        )}
      </button>
    );
  }
  return (
    <button
      type="button"
      className="gameRow"
      disabled={busy}
      onClick={() => open(game)}
      onKeyDown={navigate}
      title={`#${game.number} · ${white} vs ${black} · ${game.event}`}
    >
      <span className="truncate">{white}</span>
      <span className="truncate">{black}</span>
      <strong>{referenceResult(game.result)}</strong>
      <span className="truncate">{game.event}</span>
      <span>{props.game.year ?? "–"}</span>
    </button>
  );
}
