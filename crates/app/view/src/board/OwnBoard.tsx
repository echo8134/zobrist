import {
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Menu, type MenuPoint } from "../controls/Menu";
import type { MoveSquares } from "../generated/MoveSquares";
import type { Side } from "../generated/Side";
import type { BoardPicture, BoardProps, ReadOnlyPosition } from "./Board";
import boardStyles from "./Board.module.css";
import { Drawings } from "./Drawings";
import { at, Field, MarkedSquare, Position } from "./Position";
import styles from "./Position.module.css";
import { PromotionChooser } from "./PromotionChooser";
import { placeOf, readPlacement, squareAt } from "./placement";
import { playOn, reachOf } from "./reach";
import { marksOf, SquareMarks } from "./SquareMarks";
import { followPieces, type ShownPiece, showPlacement } from "./shownPieces";
import type { Move } from "./tabs";

const { board, framedBoard, ground, linePreview } = boardStyles;
const { onSquare, piece: pieceStyle, carried, origin, leaving, input } = styles;

/** A press turns into a drag after this many pixels. A finger is less steady than a mouse. */
const slack = { mouse: 3, touch: 8 };

const otherSide = (side: Side): Side => (side === "white" ? "black" : "white");

/** A press on a piece, from the button or finger going down until it goes up. */
type Press = {
  pointer: number;
  piece: number;
  from: string;
  start: { x: number; y: number };
  slack: number;
  heldBefore: boolean;
  carrying: boolean;
};

export function OwnReadOnlyBoard({
  fen,
  bottomSide,
  lastMove,
  framed,
}: ReadOnlyPosition) {
  return (
    <div className={framed ? framedBoard : board}>
      <section className={ground} aria-label="Preview board">
        <Position
          fen={fen}
          bottomSide={bottomSide}
          lastMove={lastMove ?? null}
          drawn={framed}
          framed={framed !== undefined}
        />
      </section>
    </div>
  );
}

/** The chess board that Zobrist draws itself. */
export function OwnBoard({
  picture,
  preview,
  marks,
  onReach,
  bottomSide,
  focused,
  inert,
  onFlip,
  onAppearance,
  offersMenu = false,
  ahead,
  onMove,
  onShapes,
}: Omit<BoardProps, "setup">) {
  // The move that the player made on this picture stays on the board until the next picture.
  const [made, setMade] = useState<{ picture: BoardPicture; move: Move }>();
  const [menu, setMenu] = useState<{
    picture: BoardPicture;
    point: MenuPoint;
  }>();
  const waitingMove = made?.picture === picture ? made.move : undefined;
  const first = ahead?.moves[0] ?? waitingMove;
  const promotes =
    first?.promotion === null &&
    picture.legalMoves.some(
      ({ from, to, promotion }) =>
        promotion && from === first.from && to === first.to,
    );
  const played = useMemo(
    () =>
      ahead?.moves.length ? ahead.moves : waitingMove ? [waitingMove] : [],
    [ahead?.moves, waitingMove],
  );
  const placement = useMemo(
    () => played.reduce(playOn, readPlacement(picture.fen)),
    [picture.fen, played],
  );
  const lastMove: MoveSquares | null = played.at(-1) ?? picture.lastMove;
  const turn = played.length % 2 ? otherSide(picture.turn) : picture.turn;

  const [dropped, setDropped] = useState<number>();
  /** The square under the pointer. */
  const [over, setOver] = useState<string>();
  const [shown, setShown] = useState(() => showPlacement(placement));
  const [shownFrom, setShownFrom] = useState(bottomSide);
  if (shown.placement !== placement) {
    setShown(followPieces(shown, placement, dropped));
    setDropped(undefined);
    setOver(undefined);
  }
  // A turned board shows its pieces at their new places at once.
  if (shownFrom !== bottomSide) {
    setShownFrom(bottomSide);
    setShown({
      ...shown,
      leaving: [],
      pieces: shown.pieces.map(({ came: _, ...piece }) => piece),
    });
  }

  // Without a list of moves ahead the board waits for the answer to the last one.
  const takesMoves =
    !inert &&
    !promotes &&
    (played.length ? ahead !== undefined : picture.legalMoves.length > 0);
  const targetsOf = (square: string) => {
    if (!takesMoves) return [];
    if (played.length) return reachOf(placement, square, lastMove);
    return picture.legalMoves
      .filter(({ from }) => from === square)
      .map(({ to }) => to);
  };
  const [heldPiece, setHeldPiece] = useState<number>();
  const held = takesMoves
    ? shown.pieces.find(
        ({ id, piece }) => id === heldPiece && piece.color === turn,
      )
    : undefined;
  const targets = held ? targetsOf(held.square) : [];
  // The marks belong to the moves of the picture, not to a move after one without an answer.
  const { marked, everyMoveRated } = marksOf(
    takesMoves && !played.length ? { held: held?.square, pointed: over } : {},
    picture.legalMoves,
    marks,
  );
  const overTarget = over !== undefined && targets.includes(over);

  const field = useRef<HTMLDivElement>(null);
  const press = useRef<Press>(undefined);
  const rightButtonEndedDrag = useRef(false);
  const [carrying, setCarrying] = useState<number>();

  function squareUnder({ clientX, clientY }: PointerEvent | ReactPointerEvent) {
    const bounds = field.current?.getBoundingClientRect();
    if (!bounds) return undefined;
    return squareAt(
      Math.floor(((clientX - bounds.left) / bounds.width) * 8),
      Math.floor(((clientY - bounds.top) / bounds.height) * 8),
      bottomSide,
    );
  }

  function elementOf(piece: number) {
    return field.current?.querySelector<HTMLElement>(`[data-id="${piece}"]`);
  }

  function letGo() {
    const { current } = press;
    if (!current) return;
    press.current = undefined;
    elementOf(current.piece)?.style.removeProperty("transform");
    setCarrying(undefined);
  }

  /** Ends a drag without a move. */
  function putBack() {
    letGo();
    setHeldPiece(undefined);
    setOver(undefined);
  }

  function play(from: string, to: string) {
    const move = { from, to, promotion: null };
    setHeldPiece(undefined);
    setOver(undefined);
    const asks =
      !played.length &&
      picture.legalMoves.some(
        (legal) => legal.promotion && legal.from === from && legal.to === to,
      );
    if (asks || !ahead) setMade({ picture, move });
    if (!asks) onMove(move);
  }

  function pressDown(event: ReactPointerEvent) {
    onReach?.();
    rightButtonEndedDrag.current = false;
    const { current } = press;
    if (current && current.pointer !== event.pointerId) {
      // A second finger ends the drag.
      putBack();
      return;
    }
    // The page can miss that a button went up. A new press then starts afresh.
    letGo();
    if (event.button !== 0 || !event.isPrimary || !takesMoves) return;
    const square = squareUnder(event);
    if (!square) return;
    if (held && targets.includes(square)) {
      // The choice of a promotion opens under the finger, where the click of this tap would choose.
      if (event.pointerType === "touch")
        event.target.addEventListener(
          "touchend",
          (end) => end.preventDefault(),
          {
            once: true,
          },
        );
      play(held.square, square);
      return;
    }
    const pressed = shown.pieces.find((piece) => piece.square === square);
    if (pressed?.piece.color !== turn) {
      setHeldPiece(undefined);
      return;
    }
    press.current = {
      pointer: event.pointerId,
      piece: pressed.id,
      from: square,
      start: { x: event.clientX, y: event.clientY },
      slack: event.pointerType === "touch" ? slack.touch : slack.mouse,
      heldBefore: held?.id === pressed.id,
      carrying: false,
    };
    setHeldPiece(pressed.id);
  }

  // The pointer can leave the board during a drag, so its way is followed on the whole window.
  const follow = {
    pointermove(event: PointerEvent) {
      const { current } = press;
      if (event.pointerId !== current?.pointer) return;
      if (event.buttons & 2) {
        rightButtonEndedDrag.current = true;
        putBack();
        return;
      }
      const { start } = current;
      if (!current.carrying) {
        const way = Math.hypot(
          event.clientX - start.x,
          event.clientY - start.y,
        );
        if (way < current.slack) return;
        current.carrying = true;
        setCarrying(current.piece);
      }
      const bounds = field.current?.getBoundingClientRect();
      const element = elementOf(current.piece);
      if (!bounds || !element) return;
      // The piece hangs with its middle at the pointer.
      const { column, row } = placeOf(current.from, bottomSide);
      const side = bounds.width / 8;
      const x = event.clientX - bounds.left - (column + 0.5) * side;
      const y = event.clientY - bounds.top - (row + 0.5) * side;
      element.style.transform = `translate(${x}px, ${y}px)`;
      setOver(squareUnder(event));
    },
    pointerup(event: PointerEvent) {
      const { current } = press;
      if (event.pointerId !== current?.pointer) return;
      letGo();
      if (event.pointerType === "touch") setOver(undefined);
      if (!current.carrying) {
        if (current.heldBefore) setHeldPiece(undefined);
        return;
      }
      const square = squareUnder(event);
      if (square && targets.includes(square)) {
        setDropped(current.piece);
        play(current.from, square);
      } else if (square !== current.from) {
        setHeldPiece(undefined);
      }
    },
    pointercancel(event: PointerEvent) {
      if (event.pointerId === press.current?.pointer) letGo();
    },
  };
  const latest = useRef(follow);
  useLayoutEffect(() => {
    latest.current = follow;
  });
  useEffect(() => {
    const events = new AbortController();
    const { signal } = events;
    for (const type of ["pointermove", "pointerup", "pointercancel"] as const)
      window.addEventListener(type, (event) => latest.current[type](event), {
        signal,
      });
    return () => events.abort();
  }, []);

  // A new position can take the piece out of the hand of the player.
  const carriedPiece = shown.pieces.find(({ id }) => id === carrying);
  useLayoutEffect(() => {
    const { current } = press;
    if (!current) return;
    if (held?.id === current.piece && held.square === current.from) return;
    press.current = undefined;
    elementOf(current.piece)?.style.removeProperty("transform");
    setCarrying(undefined);
  });

  const kingInCheck =
    picture.inCheck && !played.length
      ? shown.pieces.find(
          ({ piece }) => piece.role === "king" && piece.color === turn,
        )
      : undefined;
  const asked = promotes ? first : undefined;
  const pieceElement = (
    { id, piece, square, came }: ShownPiece,
    gone: boolean,
  ) => (
    <span
      key={id}
      className={`${onSquare} ${gone ? leaving : pieceStyle} ${id === carrying ? carried : ""}`}
      style={at(square, bottomSide)}
      data-id={id}
      data-square={square}
      data-piece={`${piece.color} ${piece.role}`}
      data-came={came}
      data-leaving={gone || undefined}
      data-movable={(!gone && takesMoves && piece.color === turn) || undefined}
      onAnimationEnd={
        gone ? () => setShown((now) => ({ ...now, leaving: [] })) : undefined
      }
    />
  );

  return (
    <div className={board} inert={inert}>
      <section
        className={`${ground} ${input}`}
        aria-label="Chessboard"
        data-carrying={carrying !== undefined || undefined}
        data-over-target={overTarget || undefined}
        onPointerDown={pressDown}
        onPointerMove={(event) => {
          onReach?.();
          if (!press.current && event.pointerType !== "touch")
            setOver(squareUnder(event));
        }}
        onPointerLeave={() => {
          if (!press.current) setOver(undefined);
        }}
        // The keys of the board work on, and no text gets selected.
        onMouseDown={(event) => event.preventDefault()}
        onContextMenu={(event) => {
          // A long press of a finger asks for a menu too.
          if (press.current || rightButtonEndedDrag.current) {
            event.preventDefault();
            event.stopPropagation();
            return;
          }
          if (event.button !== 2) return;
          event.preventDefault();
          if (!offersMenu) return;
          event.stopPropagation();
          setMenu({ picture, point: { x: event.clientX, y: event.clientY } });
        }}
      >
        <Field bottomSide={bottomSide} ref={field}>
          {lastMove &&
            [lastMove.from, lastMove.to].map((square) => (
              <MarkedSquare
                key={`last ${square}`}
                mark="last"
                square={square}
                bottomSide={bottomSide}
              />
            ))}
          {kingInCheck && (
            <MarkedSquare
              mark="check"
              square={kingInCheck.square}
              bottomSide={bottomSide}
            />
          )}
          {held && (
            <MarkedSquare
              mark="held"
              square={held.square}
              bottomSide={bottomSide}
            />
          )}
          {/* The frames of rated moves say more than the dots, so they take their place. */}
          {!everyMoveRated &&
            targets.map((square) => (
              <MarkedSquare
                key={`target ${square}`}
                mark={placement.has(square) ? "capture" : "target"}
                square={square}
                bottomSide={bottomSide}
              />
            ))}
          {overTarget && (
            <MarkedSquare mark="over" square={over} bottomSide={bottomSide} />
          )}
          <SquareMarks bottomSide={bottomSide} marks={marked} />
          {carriedPiece && (
            <span
              className={`${onSquare} ${origin}`}
              style={at(carriedPiece.square, bottomSide)}
              data-piece={`${carriedPiece.piece.color} ${carriedPiece.piece.role}`}
              data-ghost={true}
            />
          )}
          {shown.leaving.map((piece) => pieceElement(piece, true))}
          {shown.pieces.map((piece) => pieceElement(piece, false))}
          <Drawings shapes={picture} bottomSide={bottomSide} />
        </Field>
      </section>
      {preview && (
        <div className={linePreview}>
          <OwnReadOnlyBoard
            fen={preview.fen}
            lastMove={preview.lastMove}
            bottomSide={bottomSide}
          />
        </div>
      )}
      {menu && menu.picture === picture && (
        <Menu
          name="Board tools"
          placement={{ point: menu.point }}
          entries={[
            { name: "Flip board", disabled: false, run: onFlip },
            ...(onAppearance
              ? [
                  {
                    name: "Board appearance…",
                    disabled: false,
                    run: onAppearance,
                  },
                ]
              : []),
            ...(picture.squares.length || picture.arrows.length
              ? [
                  {
                    name: "Clear drawings",
                    disabled: false,
                    run: () => onShapes({ squares: [], arrows: [] }),
                  },
                ]
              : []),
          ]}
          onClose={() => setMenu(undefined)}
        />
      )}
      {asked && (
        <PromotionChooser
          side={picture.turn}
          focused={focused}
          targetSquare={asked.to}
          bottomSide={bottomSide}
          onChoose={(promotion) => {
            const move = { from: asked.from, to: asked.to, promotion };
            setMade(ahead ? undefined : { picture, move });
            onMove(move);
          }}
          onCancel={() => {
            setMade(undefined);
            ahead?.drop();
          }}
        />
      )}
    </div>
  );
}
