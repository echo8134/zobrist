import { useLayoutEffect, useRef, useState } from "react";
import type { Game, GameEdit } from "../../component";
import { Menu, type MenuAction, type MenuPoint } from "../../controls/Menu";
import { symbols, variationTools } from "../../controls/moveTools";
import type { NotationMove } from "../../generated/NotationMove";
import styles from "./Notation.module.css";

const {
  notation,
  line,
  step,
  moveNumber,
  moveText,
  comment,
  variation,
  recordedValues,
  notationScroller,
} = styles;

type MoveMenu = {
  place: string;
  point: MenuPoint;
  button: HTMLButtonElement;
  revision: number | null;
  submenu: string | null;
};

function symbolEntries<Sign extends string>(
  choices: readonly (readonly [Sign, string])[],
  current: Sign | null,
  set: (symbol: Sign | null) => void,
): MenuAction[] {
  return choices.map(([sign, name]) => ({
    name: `${sign} ${name}`,
    checked: sign === current,
    disabled: false,
    run: () => set(sign === current ? null : sign),
  }));
}

/** The recorded evaluation and clock of the current move, then the moves of the game. */
export function NotationFace({ game }: { game: Game }) {
  const { picture } = game;
  const [menu, setMenu] = useState<MoveMenu | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const place = picture.place.join();
  const staleMenu =
    menu !== null &&
    menu.revision !== null &&
    (menu.place !== place || menu.revision !== picture.revision);
  const focusMove = () =>
    scroller.current
      ?.querySelector<HTMLButtonElement>("button[aria-current]")
      ?.focus();
  useLayoutEffect(() => {
    if (staleMenu) {
      setMenu(null);
      focusMove();
    }
  }, [staleMenu]);
  const edit = async (request: GameEdit) => {
    await game.edit(request);
    // A variation edit can replace the button that held focus when the menu closed.
    requestAnimationFrame(() => {
      if (
        document.activeElement === document.body ||
        scroller.current?.contains(document.activeElement)
      )
        focusMove();
    });
  };
  return (
    <>
      {(picture.evaluation !== undefined || picture.clock !== undefined) && (
        <ul className={recordedValues} aria-label="Recorded move values">
          {picture.evaluation !== undefined && (
            <li>
              Evaluation <strong>{picture.evaluation}</strong>
            </li>
          )}
          {picture.clock !== undefined && (
            <li>
              {picture.clock.side === "white" ? "White clock" : "Black clock"}{" "}
              <strong>{picture.clock.time}</strong>
            </li>
          )}
        </ul>
      )}
      <div className={notationScroller} ref={scroller}>
        <ol className={notation}>
          {picture.startComments.length > 0 && (
            <li>
              <Comments texts={picture.startComments} />
            </li>
          )}
          <Moves
            moves={picture.notation}
            currentPlace={place}
            onGoTo={(place) => game.edit({ type: "GoTo", place })}
            onMenu={async (place, point, button) => {
              setMenu({
                place: place.join(),
                point,
                button,
                revision: null,
                submenu: null,
              });
              const arrived = await game.edit({ type: "GoTo", place });
              // A newer right click or a dismissal owns the menu while GoTo is in flight.
              setMenu((current) => {
                if (current?.point !== point) return current;
                return arrived
                  ? { ...current, revision: arrived.revision }
                  : null;
              });
            }}
          />
        </ol>
      </div>
      {menu && !staleMenu && (
        <Menu
          name="Move tools"
          placement={{
            point: menu.point,
            submenu: menu.submenu,
            onSubmenu: (submenu) => setMenu({ ...menu, submenu }),
          }}
          entries={
            menu.revision === picture.revision && menu.place === place
              ? [
                  ...variationTools(picture, (type) => edit({ type })),
                  { separator: "symbols" },
                  {
                    name: "Move symbol",
                    entries: symbolEntries(
                      symbols.move,
                      picture.moveSymbol,
                      (symbol) => edit({ type: "SetMoveSymbol", symbol }),
                    ),
                  },
                  {
                    name: "Position symbol",
                    entries: symbolEntries(
                      symbols.position,
                      picture.positionSymbol,
                      (symbol) => edit({ type: "SetPositionSymbol", symbol }),
                    ),
                  },
                ]
              : []
          }
          onClose={() => {
            setMenu(null);
            menu.button.focus();
          }}
        />
      )}
    </>
  );
}

function Comments({ texts }: { texts: readonly string[] }) {
  return texts.length > 0 && <span className={comment}>{texts.join(" ")}</span>;
}

type MovesProps = {
  moves: readonly NotationMove[];
  currentPlace: string;
  onGoTo: (place: number[]) => void;
  onMenu: (
    place: number[],
    point: MenuPoint,
    button: HTMLButtonElement,
  ) => void;
};

function Moves({ moves, currentPlace, onGoTo, onMenu }: MovesProps) {
  return moves.map((move, index) => {
    const moveBefore = moves[index - 1];
    const numbered =
      move.side === "white" ||
      moveBefore === undefined ||
      moveBefore.variations.length > 0 ||
      moveBefore.commentsAfter.length > 0 ||
      move.commentsBefore.length > 0;
    const signs = move.symbols
      .map((symbol) =>
        symbols.move.some(([sign]) => sign === symbol) ? symbol : ` ${symbol}`,
      )
      .join("");
    return (
      <li key={move.place.join()}>
        <Comments texts={move.commentsBefore} />
        <span className={step}>
          {numbered && (
            <span className={moveNumber}>
              {`${move.number}${move.side === "white" ? "." : "..."}`}
            </span>
          )}
          <button
            type="button"
            className={moveText}
            aria-current={
              move.place.join() === currentPlace ? "true" : undefined
            }
            onClick={() => onGoTo(move.place)}
            onContextMenu={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onMenu(
                move.place,
                { x: event.clientX, y: event.clientY },
                event.currentTarget,
              );
            }}
          >
            {`${move.text}${signs}`}
          </button>
        </span>
        <Comments texts={move.commentsAfter} />
        {move.variations.map((variationMoves) => (
          <span key={variationMoves[0]?.place.join()} className={variation}>
            (
            <ol className={line}>
              <Moves
                moves={variationMoves}
                currentPlace={currentPlace}
                onGoTo={onGoTo}
                onMenu={onMenu}
              />
            </ol>
            )
          </span>
        ))}
      </li>
    );
  });
}
