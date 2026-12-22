import {
  ArrowDownUp,
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  X,
} from "lucide-react";
import {
  type KeyboardEvent,
  type ReactNode,
  use,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { PreviewBoard } from "../../component";
import { IconButton } from "../../controls/IconButton";
import type { Response } from "../../generated/Response";
import { ask, errorText } from "../../ipc";
import styles from "./GamePreview.module.css";

const {
  area,
  split,
  divider,
  panel,
  heading,
  caption,
  content,
  diagram,
  moves,
  actions,
  step,
  insert,
  open,
  notice,
} = styles;

type Preview = Extract<Response, { type: "PreviewDatabaseGame" }>;

export function GamePreview({
  children,
  game,
  onOpen,
  onInsert,
  onClose,
}: {
  children: ReactNode;
  game:
    | {
        path: string;
        number: number;
        title: string;
        initialPly?: number;
      }
    | undefined;
  onOpen: (ply: number, fen: string) => void;
  /** Copies these SAN moves, played from the initial ply. Resolves to a message when nothing was added. */
  onInsert?: ((moves: string[]) => Promise<string | undefined>) | undefined;
  onClose: () => void;
}) {
  const Board = use(PreviewBoard);
  const previewArea = useRef<HTMLFieldSetElement>(null);
  const [width, setWidth] = useState(38);
  const [height, setHeight] = useState(56);
  const pane = useRef<HTMLElement>(null);
  const selected = useRef<HTMLButtonElement>(null);
  const pending = useRef(Promise.resolve());
  const [result, show] = useState<{
    path: string;
    number: number;
    answer: Preview | string;
  }>();
  const [flipped, flip] = useState(false);
  const [ply, move] = useState(0);
  const { path, number, initialPly = 0 } = game ?? {};
  const answer =
    result && result.path === path && result.number === number
      ? result.answer
      : undefined;
  const preview = typeof answer === "string" ? undefined : answer;
  const frame = preview?.frames[ply];
  const last = (preview?.frames.length ?? 1) - 1;
  const [inserting, setInserting] = useState(false);
  const [outcome, report] = useState<{ frame: object; text: string }>();

  useEffect(() => {
    if (path === undefined || number === undefined) {
      show(undefined);
      return;
    }
    let active = true;
    move(0);
    pending.current = pending.current.then(async () => {
      if (!active) return;
      try {
        const answer = await ask({ type: "PreviewDatabaseGame", path, number });
        if (active) {
          move(initialPly < answer.frames.length ? initialPly : 0);
          show({ path, number, answer });
        }
      } catch (cause) {
        if (active) show({ path, number, answer: errorText(cause) });
      }
    });
    return () => {
      active = false;
    };
  }, [path, number, initialPly]);

  useLayoutEffect(() => {
    if (selected.current?.parentElement?.contains(document.activeElement))
      selected.current.focus({ preventScroll: true });
    const button = selected.current;
    const line = button?.parentElement;
    if (!button || !line) return;
    const bounds = line.getBoundingClientRect();
    const position = button.getBoundingClientRect();
    if (position.top < bounds.top) line.scrollTop += position.top - bounds.top;
    else if (position.bottom > bounds.bottom)
      line.scrollTop += position.bottom - bounds.bottom;
  }, [frame]);

  function close() {
    onClose();
    previewArea.current
      ?.querySelector<HTMLButtonElement>('tbody button[tabindex="0"]')
      ?.focus({ preventScroll: true });
  }
  function navigateTo(target: number) {
    // At an endpoint the active navigation button becomes disabled.
    if (
      (target === 0 || target === last) &&
      pane.current?.contains(document.activeElement)
    )
      selected.current?.focus({ preventScroll: true });
    move(target);
  }

  async function insertMoves({ frames }: Preview, shown: object) {
    if (!onInsert) return;
    setInserting(true);
    // A label is the move number, a space and the SAN.
    const line = frames
      .slice(initialPly + 1, ply + 1)
      .map(({ label }) => label.slice(label.indexOf(" ") + 1));
    const text = await onInsert(line).catch(errorText);
    setInserting(false);
    report(text === undefined ? undefined : { frame: shown, text });
  }

  function navigate(event: KeyboardEvent<HTMLFieldSetElement>) {
    if (
      !(
        event.target instanceof Node &&
        event.currentTarget.contains(event.target)
      )
    )
      return;
    if (event.key === "Escape" && game) {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    const inPreview = pane.current?.contains(event.target);
    let target: number;
    switch (event.key) {
      case "ArrowUp":
      case "ArrowDown":
        if (!inPreview) return;
        target = event.key === "ArrowUp" ? ply - 1 : ply + 1;
        break;
      case "ArrowLeft":
        target = ply - 1;
        break;
      case "ArrowRight":
        target = ply + 1;
        break;
      case "Home":
        target = 0;
        break;
      case "End":
        target = last;
        break;
      default:
        return;
    }
    // The board listens on document, even while the preview is loading.
    event.stopPropagation();
    if (!game) return;
    event.preventDefault();
    if (frame && !event.ctrlKey && !event.metaKey && !event.altKey)
      navigateTo(Math.max(0, Math.min(last, target)));
  }

  return (
    <div className={area}>
      <fieldset
        ref={previewArea}
        className={split}
        aria-label="Game browser"
        onKeyDown={navigate}
        style={
          {
            "--preview-width": `${width}%`,
            "--preview-height": `${height}%`,
          } as React.CSSProperties
        }
      >
        {children}
        {game && (
          <>
            <hr
              ref={(element) => {
                if (!element) return;
                const describe = () => {
                  const vertical = element.offsetWidth < element.offsetHeight;
                  element.setAttribute(
                    "aria-orientation",
                    vertical ? "vertical" : "horizontal",
                  );
                  element.setAttribute(
                    "aria-valuenow",
                    String(vertical ? width : height),
                  );
                };
                describe();
                const watch = new ResizeObserver(describe);
                watch.observe(element);
                return () => watch.disconnect();
              }}
              tabIndex={0}
              aria-label="Resize game preview"
              aria-valuemin={30}
              aria-valuemax={65}
              title="Drag or use arrow keys to resize. Double-click to reset."
              className={divider}
              onPointerDown={(event) => {
                if (event.button === 0)
                  event.currentTarget.setPointerCapture(event.pointerId);
              }}
              onPointerMove={(event) => {
                if (!event.currentTarget.hasPointerCapture(event.pointerId))
                  return;
                const box = previewArea.current?.getBoundingClientRect();
                if (!box) return;
                const vertical =
                  event.currentTarget.offsetWidth <
                  event.currentTarget.offsetHeight;
                const ratio = vertical
                  ? (box.right - event.clientX) / box.width
                  : (box.bottom - event.clientY) / box.height;
                (vertical ? setWidth : setHeight)(
                  Math.max(30, Math.min(65, Math.round(ratio * 100))),
                );
              }}
              onKeyDown={(event) => {
                const vertical =
                  event.currentTarget.offsetWidth <
                  event.currentTarget.offsetHeight;
                const step = event.shiftKey ? 10 : 2;
                const direction =
                  event.key === (vertical ? "ArrowLeft" : "ArrowUp")
                    ? 1
                    : event.key === (vertical ? "ArrowRight" : "ArrowDown")
                      ? -1
                      : 0;
                if (!direction && event.key !== "Home" && event.key !== "End")
                  return;
                event.preventDefault();
                event.stopPropagation();
                (vertical ? setWidth : setHeight)((size) =>
                  event.key === "Home"
                    ? 30
                    : event.key === "End"
                      ? 65
                      : Math.max(30, Math.min(65, size + direction * step)),
                );
              }}
              onDoubleClick={() => {
                setWidth(38);
                setHeight(56);
              }}
            />

            <aside aria-label="Game preview" className={panel} ref={pane}>
              <header className={heading}>
                <div>
                  <div className={caption}>
                    Game preview · {game.number.toLocaleString("en")}
                  </div>
                  <h2 title={game.title}>{game.title}</h2>
                </div>
                <IconButton
                  name="Flip preview board"
                  icon={ArrowDownUp}
                  pressed={flipped}
                  disabled={!frame}
                  onClick={() => flip(!flipped)}
                />
                <IconButton name="Close preview" icon={X} onClick={close} />
              </header>
              {answer === undefined && <p role="status">Loading game…</p>}
              {typeof answer === "string" && <p role="alert">{answer}</p>}
              {preview && frame && Board && (
                <>
                  <div className={content}>
                    <div className={diagram} tabIndex={-1}>
                      <Board
                        fen={frame.fen}
                        bottomSide={flipped ? "black" : "white"}
                      />
                    </div>
                    <nav aria-label="Main line" className={moves}>
                      {preview.frames.map((position, index) => (
                        <button
                          type="button"
                          key={position.label}
                          ref={index === ply ? selected : undefined}
                          data-second={
                            index === 1 && position.label.includes("...")
                          }
                          aria-current={index === ply ? "step" : undefined}
                          tabIndex={index === ply ? 0 : -1}
                          onClick={() => move(index)}
                        >
                          {position.label}
                        </button>
                      ))}
                    </nav>
                  </div>
                  {preview.truncated && (
                    <p className={notice}>
                      The preview stops at {preview.frames[last]?.label}. Open
                      the game to continue.
                    </p>
                  )}
                  {outcome?.frame === frame && (
                    <p role="status" className={notice}>
                      {outcome.text}
                    </p>
                  )}
                  <footer className={actions}>
                    <IconButton
                      name="Start position (Home)"
                      icon={ChevronsLeft}
                      disabled={!ply}
                      onClick={() => navigateTo(0)}
                    />
                    <IconButton
                      name="Previous move (←)"
                      icon={ChevronLeft}
                      disabled={!ply}
                      onClick={() => navigateTo(ply - 1)}
                    />
                    <span className={step} aria-live="polite">
                      {frame.label}
                    </span>
                    <IconButton
                      name="Next move (→)"
                      icon={ChevronRight}
                      disabled={ply === last}
                      onClick={() => navigateTo(ply + 1)}
                    />
                    <IconButton
                      name="Last preview position (End)"
                      icon={ChevronsRight}
                      disabled={ply === last}
                      onClick={() => navigateTo(last)}
                    />
                    {onInsert && (
                      <button
                        type="button"
                        className={insert}
                        disabled={ply <= initialPly || inserting}
                        onClick={() => void insertMoves(preview, frame)}
                      >
                        Insert
                      </button>
                    )}
                    <button
                      type="button"
                      className={open}
                      onClick={() => onOpen(ply, frame.fen)}
                    >
                      Open here <ArrowUpRight aria-hidden="true" />
                    </button>
                  </footer>
                </>
              )}
            </aside>
          </>
        )}
      </fieldset>
    </div>
  );
}
