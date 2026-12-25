import { ChevronLeft, ChevronRight } from "lucide-react";
import {
  type ReactNode,
  use,
  useEffect,
  useEffectEvent,
  useState,
} from "react";
import { LibraryRevision, type PageApp } from "../../component";
import { IconButton } from "../../controls/IconButton";
import type { DatabaseGameTarget } from "../../generated/DatabaseGameTarget";
import { ask, errorText } from "../../ipc";
import styles from "./TacticsPage.module.css";

const { pager } = styles;

/** What one look at a database finds. */
export type Look<Position> = {
  found: Position[];
  /** The game to continue from, unless the database ends here. */
  next: number | null;
  /** The number of the last game looked at, where the page tells how many hold no position. */
  seen?: number;
};

/** The positions of a database one after the other. More are read while the player solves. */
export function Positions<Position extends { number: number }>({
  active,
  look,
  waiting,
  none,
  children,
}: {
  active: boolean;
  /** Looks from this game on. Another database or player needs another key. */
  look: (from: number) => Promise<Look<Position>>;
  waiting: (from: number) => string;
  none: ReactNode;
  children: (place: {
    shown: Position;
    next: (() => void) | undefined;
    pager: ReactNode;
    /** The games so far without a position. */
    leftOut: number;
  }) => ReactNode;
}) {
  const library = use(LibraryRevision);
  const [found, setFound] = useState<Position[]>([]);
  const [next, setNext] = useState<number | null>(1);
  const [seen, setSeen] = useState(0);
  const [index, goTo] = useState(0);
  const [problem, report] = useState<string>();
  const shown = found[index];
  // The next games are read while the player still solves the last known position.
  const wanted = active && problem === undefined && index >= found.length - 1;

  const lookAgain = useEffectEvent(() => {
    if (next === null) setNext((found.at(-1)?.number ?? 0) + 1);
  });
  // A database only grows at its end, so the positions found so far stay.
  useEffect(() => {
    if (active) lookAgain();
  }, [active, library]);

  useEffect(() => {
    if (!wanted || next === null) return;
    let current = true;
    look(next).then(
      (answer) => {
        if (!current) return;
        setFound((earlier) => [...earlier, ...answer.found]);
        setNext(answer.next);
        setSeen(answer.seen ?? 0);
      },
      (cause) => {
        if (current) report(errorText(cause));
      },
    );
    return () => {
      current = false;
    };
  }, [wanted, next, look, library]);

  const alert = problem && (
    <p role="alert">
      {problem}{" "}
      <button
        type="button"
        className="actionButton"
        onClick={() => report(undefined)}
      >
        Try again
      </button>
    </p>
  );
  if (!shown)
    return (
      alert || (next === null ? none : <p role="status">{waiting(next)}</p>)
    );
  return (
    <>
      {alert}
      {children({
        shown,
        next: index + 1 < found.length ? () => goTo(index + 1) : undefined,
        leftOut: Math.max(0, seen - found.length),
        pager: (
          <nav className={pager} aria-label="Positions">
            <IconButton
              name="Previous position"
              icon={ChevronLeft}
              disabled={index === 0}
              onClick={() => goTo(index - 1)}
            />
            <span>
              {(index + 1).toLocaleString("en")} of{" "}
              {found.length.toLocaleString("en")}
              {next !== null && "+"}
            </span>
            <IconButton
              name="Skip to next position"
              icon={ChevronRight}
              disabled={index + 1 >= found.length}
              onClick={() => goTo(index + 1)}
            />
          </nav>
        ),
      })}
    </>
  );
}

/** Opens a game on a board, or returns why it cannot. */
export async function openGame(app: PageApp, target: DatabaseGameTarget) {
  const stillHere = app.followSelection();
  try {
    const { answer } = await ask({ type: "OpenDatabaseGame", ...target });
    if (answer.type === "Refusal")
      return answer.system ?? `Game ${target.number} could not be opened.`;
    app.openOnBoard({
      game: answer.game,
      picture: answer.picture,
      databaseTarget: target,
      background: !stillHere(),
    });
  } catch (cause) {
    return errorText(cause);
  }
  return undefined;
}
