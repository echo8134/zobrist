import {
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
} from "lucide-react";
import type { ReactNode } from "react";
import { IconButton } from "../controls/IconButton";
import type { Side } from "../generated/Side";
import styles from "./BoardPage.module.css";
import { federationFlags } from "./federationFlags";

const {
  tileBoard,
  boardColumn,
  withPlayers,
  playerRow,
  playerLabel,
  playerDetails,
  playerHeading,
  playerTitle,
  playerName,
  playerOrigin,
  rating,
  stone,
  toMove,
  playerTimes,
  remaining,
  spent,
  navigation,
  gameNavigation,
} = styles;

/** What a game tells about one of its players. A row leaves out whatever is not recorded. */
export type Player = {
  name?: string | undefined;
  title?: string | undefined;
  federation?: string | undefined;
  elo?: string | undefined;
  clock?: string | undefined;
  elapsed?: string | undefined;
};

function recorded(text: string | undefined) {
  const value = text?.trim();
  return value && value !== "?" && value !== "-" ? value : undefined;
}

function PlayerLabel({
  side,
  player,
  moves,
}: {
  side: Side;
  player: Player;
  moves: boolean;
}) {
  const color = side === "white" ? "White" : "Black";
  const name = recorded(player.name);
  const title = recorded(player.title);
  const federation = recorded(player.federation);
  const elo = recorded(player.elo);
  const flag =
    federation &&
    !navigator.platform?.startsWith("Win") &&
    Object.hasOwn(federationFlags, federation)
      ? federationFlags[federation]
      : undefined;
  const { clock, elapsed } = player;
  return (
    <>
      <div className={playerLabel}>
        <span
          className={stone}
          data-side={side}
          role="img"
          aria-label={`${color} player`}
        />
        <div className={playerDetails}>
          <div className={playerHeading}>
            {title && <span className={playerTitle}>{title}</span>}
            <span className={playerName} title={name}>
              {name ?? color}
            </span>
            {moves && (
              <span
                className={toMove}
                role="img"
                title={`${color} to move`}
                aria-label={`${color} to move`}
              />
            )}
          </div>
          {(federation || elo) && (
            <div className={playerOrigin}>
              {flag ? (
                <span role="img" title={federation} aria-label={federation}>
                  {flag}
                </span>
              ) : (
                federation && <span>{federation}</span>
              )}
              {elo && <span className={rating}>{elo}</span>}
            </div>
          )}
        </div>
      </div>
      {(clock || elapsed) && (
        <div className={playerTimes}>
          {clock && (
            <span
              className={remaining}
              role="img"
              aria-label={`${color} clock ${clock}`}
            >
              {clock}
            </span>
          )}
          {elapsed && (
            <span
              className={spent}
              role="img"
              aria-label={`${color} spent ${elapsed}`}
            >
              {`spent ${elapsed}`}
            </span>
          )}
        </div>
      )}
    </>
  );
}

/**
 * The board in its tile between its two players. The player of the bottom side sits below
 * with the navigation, so the rows change places when the board turns.
 */
export function PlayerBoard({
  bottomSide,
  turn,
  players,
  hasMoves,
  navigation,
  children,
}: {
  bottomSide: Side;
  turn: Side;
  players: Record<Side, Player>;
  /** Whether the lower row keeps room for a clock beside the move controls. */
  hasMoves: boolean;
  navigation: ReactNode;
  children: ReactNode;
}) {
  const topSide = bottomSide === "white" ? "black" : "white";
  return (
    <div className={tileBoard}>
      <div className={`${boardColumn} ${withPlayers}`}>
        <div className={playerRow}>
          <PlayerLabel
            side={topSide}
            player={players[topSide]}
            moves={turn === topSide}
          />
        </div>
        {children}
        <div className={playerRow} data-has-moves={hasMoves}>
          <PlayerLabel
            side={bottomSide}
            player={players[bottomSide]}
            moves={turn === bottomSide}
          />
          {navigation}
        </div>
      </div>
    </div>
  );
}

/** The steps through a line, in the order of their buttons, each with the key that takes it. */
export const moveSteps = [
  { key: "Home", name: "Starting position", icon: ChevronsLeft },
  { key: "ArrowLeft", name: "Previous move", icon: ChevronLeft },
  { key: "ArrowRight", name: "Next move", icon: ChevronRight },
  { key: "End", name: "End of line", icon: ChevronsRight },
] as const;

export type MoveStep = (typeof moveSteps)[number];

/** The button that turns the board, then the steps the board offers. */
export function MoveNavigation({
  flip,
  step,
  children,
}: {
  flip: { name: string; pressed?: boolean; run: () => void };
  /** What a step does here, or nothing where the board never offers it. */
  step: (
    step: MoveStep,
  ) => { title?: string; disabled: boolean; go: () => void } | undefined;
  children?: ReactNode;
}) {
  return (
    <nav className={navigation} aria-label="Move navigation">
      {children}
      <IconButton
        name={flip.name}
        icon={ArrowUpDown}
        {...(flip.pressed !== undefined && { pressed: flip.pressed })}
        onClick={flip.run}
      />
      {moveSteps.map((each) => {
        const offered = step(each);
        return (
          offered && (
            <IconButton
              key={each.key}
              name={each.name}
              {...(offered.title !== undefined && { title: offered.title })}
              icon={each.icon}
              disabled={offered.disabled}
              onClick={offered.go}
            />
          )
        );
      })}
    </nav>
  );
}

/** Where the game on the board stands in the list it came from, between the steps to its neighbours. */
export function GameNavigation({
  position,
  total,
  busy,
  browse,
}: {
  position: number;
  total: number;
  busy: boolean;
  browse: (direction: -1 | 1) => void;
}) {
  return (
    <nav className={gameNavigation} aria-label="Game list" aria-busy={busy}>
      <button
        type="button"
        aria-label="Previous game"
        title="Previous game"
        disabled={busy || position <= 1}
        onClick={() => browse(-1)}
      >
        <ChevronLeft aria-hidden="true" />
      </button>
      <span aria-live="polite" aria-atomic="true">
        Game {position.toLocaleString("en")} of {total.toLocaleString("en")}
      </span>
      <button
        type="button"
        aria-label="Next game"
        title="Next game"
        disabled={busy || position >= total}
        onClick={() => browse(1)}
      >
        <ChevronRight aria-hidden="true" />
      </button>
    </nav>
  );
}
