import { Eye, EyeOff, GitBranch } from "lucide-react";
import {
  type ReactNode,
  use,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  acceptsBoardShortcut,
  CloseTile,
  FaceIdentity,
  type Game,
  isSaveKey,
} from "../../component";
import { Menu, type MenuAction, type MenuPoint } from "../../controls/Menu";
import { symbols, variationTools } from "../../controls/moveTools";
import type { MoveAction } from "../../generated/MoveAction";
import type { NotationMove } from "../../generated/NotationMove";
import styles from "./Notation.module.css";
import {
  annotationShortcut,
  containsSelection,
  currentMove,
  type NotationView,
  notationViews,
  trainingLine,
} from "./notationView";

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
  heading,
  headline,
  context,
  result,
  empty,
  commentTools,
  commentField,
  commit,
  problem,
  displayTools,
  branchCount,
} = styles;

type MoveMenu = {
  move: NotationMove;
  point: MenuPoint;
  button: HTMLButtonElement;
  revision: number;
  editRevision: number;
  submenu: string | null;
};

type CommentSide = "before" | "after";
type Draft = Pick<MoveMenu, "move" | "editRevision"> & {
  side: CommentSide;
  text: string;
};
// Pages unmount the notation. Keep a draft only for the exact picture it belongs to.
const drafts = new WeakMap<Game["picture"], Draft>();

export function hasDraft(picture: Game["picture"]) {
  return drafts.has(picture);
}

function commentText(move: NotationMove, side: CommentSide) {
  return (side === "before" ? move.commentsBefore : move.commentsAfter).join(
    " ",
  );
}

function moveLabel(move: NotationMove) {
  return `${move.number}${move.side === "white" ? "." : "..."} ${move.text}`;
}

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
export function NotationFace({
  game,
  focused,
}: {
  game: Game;
  focused: boolean;
}) {
  const { picture } = game;
  const closeTile = use(CloseTile);
  const face = use(FaceIdentity);
  const [view, setView] = useState<NotationView>(
    () => notationViews.get(face) ?? { training: false, folded: false },
  );
  const [preview, setPreview] = useState<Game["picture"] | null>(null);
  const revealed = preview === picture;
  const changeView = (next: NotationView) => {
    notationViews.set(face, next);
    setView(next);
    setPreview(null);
  };
  const toggleTraining = () =>
    changeView({ ...view, training: !view.training });
  const toggleVariations = () =>
    changeView({ training: false, folded: !view.folded });
  const expanded =
    view.expanded?.revision === picture.editRevision
      ? view.expanded.places
      : undefined;
  const toggleBranch = (key: string) => {
    const places = new Set(expanded);
    if (!places.delete(key)) places.add(key);
    changeView({
      ...view,
      expanded: { revision: picture.editRevision, places },
    });
  };
  const [menu, setMenu] = useState<MoveMenu | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState<Draft | null>(
    () => drafts.get(picture) ?? null,
  );
  const training = view.training && !draft;
  const visible = training
    ? trainingLine(picture.notation, picture.place, revealed)
    : picture.notation;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const pendingText = useRef(draft?.text ?? "");
  const anchor = useRef<{
    top: number;
    selection?: [number, number];
  } | null>(null);
  const returnTo = useRef<{ button: HTMLButtonElement; top: number } | null>(
    null,
  );
  const startComment = useCallback(
    (move: NotationMove, side: CommentSide, target: HTMLElement) => {
      anchor.current = { top: target.getBoundingClientRect().top };
      const selection = window.getSelection();
      if (
        target.hasAttribute("data-editable") &&
        selection?.rangeCount === 1 &&
        !selection.isCollapsed
      ) {
        const range = selection.getRangeAt(0);
        if (
          range.startContainer === target.firstChild &&
          range.endContainer === target.firstChild
        )
          anchor.current.selection = [range.startOffset, range.endOffset];
      }
      pendingText.current = commentText(move, side);
      setDraft({
        move,
        side,
        text: pendingText.current,
        editRevision: picture.editRevision,
      });
    },
    [picture.editRevision],
  );
  useLayoutEffect(() => {
    if (!draft) {
      drafts.delete(picture);
      return;
    }
    drafts.set(picture, draft);
    return () => {
      drafts.set(picture, { ...draft, text: pendingText.current });
    };
  }, [draft, picture]);
  const staleDraft =
    draft !== null && draft.editRevision !== picture.editRevision;
  useLayoutEffect(() => {
    const field = input.current;
    const pane = scroller.current;
    if (!field || !pane || !draft) return;
    const button = pane.querySelector<HTMLButtonElement>(
      "button[data-editing]",
    );
    if (anchor.current !== null) {
      if (button)
        pane.scrollTop +=
          button.getBoundingClientRect().top - anchor.current.top;
      field.focus({ preventScroll: true });
      if (anchor.current.selection)
        field.setSelectionRange(...anchor.current.selection);
      anchor.current = null;
    }
    const reveal = () => {
      const viewport = pane.getBoundingClientRect();
      const bounds = field.getBoundingClientRect();
      const row = button?.getBoundingClientRect();
      const top = Math.min(row?.top ?? bounds.top, bounds.top);
      const bottom = Math.max(row?.bottom ?? bounds.bottom, bounds.bottom);
      if (top < viewport.top) pane.scrollTop += top - viewport.top;
      else if (bottom > viewport.bottom)
        pane.scrollTop += Math.min(
          top - viewport.top,
          bottom - viewport.bottom,
        );
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(pane);
    observer.observe(field);
    return () => observer.disconnect();
  }, [draft, staleDraft]);
  function cancelComment() {
    setDraft(null);
    setError("");
    const button = scroller.current?.querySelector<HTMLButtonElement>(
      "button[data-editing]",
    );
    if (button) {
      returnTo.current = { button, top: button.getBoundingClientRect().top };
      if (input.current?.closest("main")?.matches(":focus-within"))
        button.focus({ preventScroll: true });
    }
  }
  async function saveComment() {
    if (!draft || saving || staleDraft) return;
    const text = pendingText.current.trim();
    if (text === commentText(draft.move, draft.side)) {
      cancelComment();
      return;
    }
    setSaving(true);
    try {
      const answer = await game.edit({
        type: "EditMove",
        place: draft.move.place,
        revision: picture.revision,
        editRevision: draft.editRevision,
        action: {
          type: draft.side === "before" ? "SetCommentBefore" : "SetComment",
          text,
        },
      });
      if (answer) {
        if (expanded) {
          changeView({
            ...view,
            expanded: { revision: answer.editRevision, places: expanded },
          });
        }
        cancelComment();
      } else
        setError(
          "Could not save this PGN comment. Check the text and try again.",
        );
    } catch {
      setError("Could not save the comment. Try again.");
    } finally {
      setSaving(false);
    }
  }
  const field = draft && (
    <textarea
      ref={input}
      className={commentField}
      aria-label={`Comment ${draft.side} ${moveLabel(draft.move)}`}
      placeholder="Add a comment…"
      rows={2}
      defaultValue={pendingText.current}
      readOnly={saving || staleDraft}
      onContextMenu={(event) => event.stopPropagation()}
      onChange={(event) => {
        pendingText.current = event.currentTarget.value;
        if (error) setError("");
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Escape") {
          event.preventDefault();
          if (!saving) cancelComment();
        } else if (event.key === "Enter" && !event.shiftKey) {
          event.preventDefault();
          void saveComment();
        } else if (isSaveKey(event.nativeEvent)) {
          // The board handles the same key and waits for this edit before saving the game.
          void saveComment();
        }
      }}
    />
  );
  const place = picture.place.join();
  useLayoutEffect(() => {
    if (!focused || draft || training || !place) return;
    const annotate = (event: KeyboardEvent) => {
      const key = annotationShortcut(event);
      if (!key || !acceptsBoardShortcut(event)) return;
      const button = scroller.current?.querySelector<HTMLButtonElement>(
        "button[aria-current]",
      );
      if (!button?.getClientRects().length) return;
      const move = currentMove(picture.notation, place);
      if (!move) return;
      event.preventDefault();
      if (key === "before" || key === "after") {
        startComment(move, key, button);
      } else {
        void game.edit({
          type: "EditMove",
          revision: picture.revision,
          editRevision: picture.editRevision,
          place: move.place,
          action: {
            type: "SetMoveSymbol",
            symbol: move.moveSymbol === key ? null : key,
          },
        });
      }
    };
    document.addEventListener("keydown", annotate);
    return () => document.removeEventListener("keydown", annotate);
  }, [focused, draft, training, place, picture, game, startComment]);
  useLayoutEffect(() => {
    const pane = scroller.current;
    if (!pane || draft) return;
    const edited = returnTo.current;
    returnTo.current = null;
    const reveal = () => {
      const viewport = pane.getBoundingClientRect();
      // Replacing a long note changes the scroll range, even when the board stays put.
      if (edited && pane.contains(edited.button)) {
        const row = edited.button.getBoundingClientRect();
        const top = Math.max(
          viewport.top,
          Math.min(edited.top, viewport.bottom - row.height),
        );
        pane.scrollTop += row.top - top;
        return;
      }
      if (!place && !revealed) {
        pane.scrollTop = 0;
        return;
      }
      const active = pane.querySelector(
        revealed ? "ol > li:last-child button" : "button[aria-current]",
      );
      if (!active) return;
      const row = active.getBoundingClientRect();
      if (row.top < viewport.top || row.bottom > viewport.bottom) {
        pane.scrollTop +=
          row.top - viewport.top - (viewport.height - row.height) / 2;
      }
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(pane);
    return () => observer.disconnect();
  }, [place, revealed, training, view.folded, draft]);
  const staleMenu =
    menu !== null &&
    (menu.revision !== picture.revision ||
      menu.editRevision !== picture.editRevision);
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
  const edit = async (action: MoveAction) => {
    if (!menu || staleMenu) return;
    await game.edit({
      type: "EditMove",
      revision: menu.revision,
      editRevision: menu.editRevision,
      place: menu.move.place,
      action,
    });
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
      {draft ? (
        <div className={commentTools} data-comment-tools="">
          <strong>
            {draft.side === "before" ? "Before" : "After"}{" "}
            {moveLabel(draft.move)}
          </strong>
          <button
            type="button"
            aria-label="Cancel comment"
            title="Cancel (Esc)"
            disabled={saving}
            onClick={cancelComment}
          >
            Cancel
          </button>
          <button
            type="button"
            aria-label="Save comment"
            className={commit}
            title="Save comment (Enter)"
            disabled={saving || staleDraft}
            onClick={() => void saveComment()}
          >
            Save
          </button>
        </div>
      ) : training ? null : (
        <GameHeading picture={picture} />
      )}
      {error && !staleDraft && (
        <p className={problem} role="alert">
          {error}
        </p>
      )}
      {!draft &&
        !training &&
        (picture.evaluation !== undefined || picture.clock !== undefined) && (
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
        {staleDraft && field}
        {staleDraft && (
          <p className={problem} role="alert">
            The game changed. Copy your draft and reopen the comment.
          </p>
        )}
        {!training &&
          picture.notation.length === 0 &&
          picture.startComments.length === 0 && (
            <p className={empty}>
              Play a move or paste a PGN from the Edit menu.
            </p>
          )}
        {training && !visible.length && (
          <p className={empty}>
            {picture.turn === "white" ? "White" : "Black"} to move
          </p>
        )}
        <ol className={notation} aria-live={training ? "polite" : undefined}>
          {!training && picture.startComments.length > 0 && (
            <li>
              <span className={comment}>{picture.startComments.join(" ")}</span>
            </li>
          )}
          <Moves
            moves={visible}
            folds={
              view.folded && !training ? { expanded, toggleBranch } : undefined
            }
            currentPlace={place}
            editing={draft && !staleDraft ? draft.move.place.join() : undefined}
            side={draft?.side}
            field={field}
            onComment={draft || training ? undefined : startComment}
            onGoTo={(place) => game.edit({ type: "GoTo", place })}
            onMenu={(move, point, button) => {
              setMenu({
                move,
                point,
                button,
                revision: picture.revision,
                editRevision: picture.editRevision,
                submenu: null,
              });
            }}
          />
        </ol>
        {!training && scores[picture.result] && (
          <span className={result}>{scores[picture.result]}</span>
        )}
      </div>
      {!draft && (picture.notation.length > 0 || training) && (
        <fieldset className={displayTools} aria-label="Notation display">
          <button
            type="button"
            aria-pressed={training}
            title={
              training
                ? "Exit training"
                : "Hide the continuation, annotations and game result"
            }
            onClick={toggleTraining}
          >
            <EyeOff aria-hidden="true" />
            Training
          </button>
          {training ? (
            <button
              type="button"
              disabled={!picture.hasNextMove}
              onClick={() => setPreview(revealed ? null : picture)}
              title="Preview the next move without playing it"
            >
              <Eye aria-hidden="true" />
              {picture.hasNextMove
                ? revealed
                  ? "Hide next"
                  : "Reveal next"
                : "End of line"}
            </button>
          ) : (
            picture.notation.some((move) => move.variations.length > 0) && (
              <button
                type="button"
                aria-expanded={!view.folded}
                title={
                  view.folded
                    ? "Expand all variations"
                    : "Collapse variations outside the current line"
                }
                onClick={toggleVariations}
              >
                <GitBranch aria-hidden="true" />
                Variations
              </button>
            )
          )}
        </fieldset>
      )}
      {menu && !staleMenu && (
        <Menu
          name="Move tools"
          placement={{
            point: menu.point,
            submenu: menu.submenu,
            onSubmenu: (submenu) => setMenu({ ...menu, submenu }),
          }}
          entries={[
            ...variationTools(menu.move, (type) => edit({ type })),
            ...(training
              ? [
                  { separator: "display" },
                  {
                    name: "Exit training",
                    disabled: false,
                    run: toggleTraining,
                  },
                ]
              : [
                  { separator: "symbols" },
                  {
                    name: "Move symbol",
                    entries: symbolEntries(
                      symbols.move,
                      menu.move.moveSymbol,
                      (symbol) => edit({ type: "SetMoveSymbol", symbol }),
                    ),
                  },
                  {
                    name: "Position symbol",
                    entries: symbolEntries(
                      symbols.position,
                      menu.move.positionSymbol,
                      (symbol) => edit({ type: "SetPositionSymbol", symbol }),
                    ),
                  },
                  { separator: "comment" },
                  ...(["before", "after"] as const).map((side) => ({
                    name: `${commentText(menu.move, side) ? "Edit comment" : "Comment"} ${side}`,
                    shortcut: side === "before" ? "Shift+C" : "C",
                    disabled: draft !== null,
                    run: () => startComment(menu.move, side, menu.button),
                  })),
                ]),
            ...(closeTile
              ? [
                  { separator: "tile" },
                  { name: "Close tile", disabled: false, run: closeTile },
                ]
              : []),
          ]}
          onClose={() => {
            setMenu(null);
            menu.button.focus({ preventScroll: true });
          }}
        />
      )}
    </>
  );
}

const scores = {
  whiteWin: "1–0",
  blackWin: "0–1",
  draw: "½–½",
  unknown: "",
};

function GameHeading({ picture }: Pick<Game, "picture">) {
  const tag = (name: string) => {
    const text = picture.tags.find((item) => item.name === name)?.value;
    return text && !/^[?.]+$/.test(text) ? text : undefined;
  };
  const white = tag("White");
  const black = tag("Black");
  const opening =
    [tag("Opening"), tag("Variation")].filter(Boolean).join(" · ") || undefined;
  const event = tag("Event");
  const code = tag("ECO");
  const date = tag("Date")?.replace(/(?:\.\?\?)+$/, "");
  const players =
    white || black ? [white ?? "White", black ?? "Black"] : undefined;
  const title = players?.join(" – ") ?? event ?? opening ?? code;
  const details = [event, date, code, opening]
    .filter((value) => value && value !== title)
    .join(" · ");
  if (!title && !details) return null;
  return (
    <div className={heading}>
      {title && (
        <h2 className={headline} title={title}>
          {players ? (
            <>
              <span>{players[0]}</span>
              {" – "}
              <span>{players[1]}</span>
            </>
          ) : (
            title
          )}
        </h2>
      )}
      {details && (
        <div className={context} title={details}>
          {details}
        </div>
      )}
    </div>
  );
}

type MovesProps = {
  moves: readonly NotationMove[];
  folds:
    | {
        expanded: ReadonlySet<string> | undefined;
        toggleBranch: (key: string) => void;
      }
    | undefined;
  currentPlace: string;
  editing: string | undefined;
  side: CommentSide | undefined;
  field: ReactNode;
  onComment:
    | ((move: NotationMove, side: CommentSide, target: HTMLElement) => void)
    | undefined;
  onGoTo: (place: number[]) => void;
  onMenu: (
    move: NotationMove,
    point: MenuPoint,
    button: HTMLButtonElement,
  ) => void;
};

function Moves({
  moves,
  folds,
  currentPlace,
  editing,
  side,
  field,
  onComment,
  onGoTo,
  onMenu,
}: MovesProps) {
  return moves.map((move, index) => {
    const key = move.place.join();
    const expanded = folds?.expanded?.has(key) ?? false;
    const selected = folds
      ? move.variations.filter((branch) =>
          containsSelection(branch, currentPlace, editing),
        )
      : move.variations;
    const hidden = move.variations.length - selected.length;
    const branches = expanded ? move.variations : selected;
    const moveBefore = moves[index - 1];
    const editingHere = editing === key;
    function note(at: CommentSide) {
      if (editingHere && side === at) return field;
      const texts = at === "before" ? move.commentsBefore : move.commentsAfter;
      if (!texts.length) return null;
      // A targeted edit replaces the entire side. Don't merge independent PGN comments.
      if (!onComment || texts.length > 1)
        return <span className={comment}>{texts.join(" ")}</span>;
      return (
        <span
          className={comment}
          role="note"
          data-editable={at}
          title={`Double-click to edit comment ${at} ${moveLabel(move)}`}
          onDoubleClick={(event) => {
            if (
              event.altKey ||
              event.ctrlKey ||
              event.metaKey ||
              event.shiftKey
            )
              return;
            onComment(move, at, event.currentTarget);
          }}
        >
          {texts[0]}
        </span>
      );
    }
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
      <li key={key}>
        {note("before")}
        <span className={step}>
          {numbered && (
            <span className={moveNumber}>
              {`${move.number}${move.side === "white" ? "." : "..."}`}
            </span>
          )}
          <button
            type="button"
            className={moveText}
            data-editing={editingHere || undefined}
            aria-current={key === currentPlace ? "true" : undefined}
            onClick={() => onGoTo(move.place)}
            onContextMenu={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onMenu(
                move,
                { x: event.clientX, y: event.clientY },
                event.currentTarget,
              );
            }}
          >
            {`${move.text}${signs}`}
          </button>
        </span>
        {note("after")}
        {folds && hidden > 0 && (
          <button
            type="button"
            className={branchCount}
            aria-expanded={expanded}
            aria-label={
              expanded
                ? `Collapse variations at ${moveLabel(move)}`
                : `Show variations, ${hidden} hidden at ${moveLabel(move)}`
            }
            title={
              expanded ? "Collapse variations here" : "Expand variations here"
            }
            onClick={() => folds.toggleBranch(key)}
          >
            {expanded ? "−" : "+"}
            {hidden}
          </button>
        )}
        {branches.map((variationMoves) => (
          <span key={variationMoves[0]?.place.join()} className={variation}>
            (
            <ol className={line}>
              <Moves
                moves={variationMoves}
                folds={folds}
                currentPlace={currentPlace}
                editing={editing}
                side={side}
                field={field}
                onComment={onComment}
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
