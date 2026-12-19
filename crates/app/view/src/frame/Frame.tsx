import {
  type PointerEvent,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { BoardPage, type Boards } from "../board/BoardPage";
import { boardSession } from "../board/boardSession";
import {
  activeSplit,
  apply,
  type Change,
  closeOrAsk,
  closeTab,
  openTab,
  type Shown,
  sectionKey,
  sectionTab,
  splitFor,
  type Tab,
  type TabKey,
  tabName,
  tabOrigin,
} from "../board/tabs";
import {
  type App,
  BoardIdentity,
  type Component,
  isSaveKey,
  type Notices,
} from "../component";
import { components } from "../components/list";
import { opensGameInBackground } from "../controls/GameRows";
import type { MenuAction } from "../controls/Menu";
import { answersOnTheirWay, ask } from "../ipc";
import styles from "./Frame.module.css";
import { IconBar, sectionEntry } from "./IconBar";
import { type Listed, PageArea } from "./PageArea";
import { copyTiles, useTiles } from "./TileLayer";
import { TopBar } from "./TopBar";
import { faces, type Tile } from "./tiles";

declare global {
  interface WindowEventMap {
    "zobrist-file-drop": CustomEvent<Notices["pathsDropped"]>;
  }
}

const {
  frame,
  startup,
  waiting: waitingLine,
  problem: problemLine,
  workspaceArea,
  divider,
  target,
} = styles;

const listedComponents: readonly Component[] = components;

type Workspace = { compare: boolean };
type Half = 0 | 1;

function faceOf(tile: Tile): Component["beside"] {
  return faces.find(({ beside }) => beside.tile.name === tile.kind)?.beside;
}

function newWorkspace(compare: boolean, previous?: Workspace): Workspace {
  const workspace = { compare };
  copyTiles(previous, workspace, (from, to) =>
    faceOf(to)?.copySelection?.(from, to),
  );
  return workspace;
}

function BoardWorkspace({
  tab,
  boards,
  workspace,
  side,
  focused,
  splitAction,
  onCompare,
}: {
  tab: Tab;
  boards: Boards;
  workspace: Workspace;
  side: "A" | "B" | undefined;
  focused: boolean;
  splitAction: MenuAction;
  onCompare: () => void;
}) {
  const compare = side !== undefined || workspace.compare;
  const app = useMemo<App>(
    () => ({
      ...boards.app,
      openOnBoard: (opened) =>
        boards.change({ ...opened, type: "openTab", origin: tab.game }),
    }),
    [boards, tab.game],
  );
  const tiles = useTiles(
    (tile) => faceOf(tile)?.copySelection?.(workspace, tile),
    workspace,
    compare,
    (tile) => {
      if (!side) onCompare();
      faceOf(tile)?.startComparison?.(tile);
    },
  );
  return (
    <BoardIdentity value={workspace}>
      <BoardPage
        tab={tab}
        boards={{ ...boards, app }}
        side={side}
        focused={focused}
        tiles={{
          ...tiles,
          layout: [splitAction, { separator: "tiles" }, ...tiles.layout],
        }}
        faces={faces}
      />
    </BoardIdentity>
  );
}

export function Frame() {
  const [shown, setShown] = useState<Shown>();
  const [problem, setProblem] = useState<string>();
  const [waiting, setWaiting] = useState<string | null>(null);
  const [checkpointProblem, setCheckpointProblem] = useState<string>();
  const draftDialog = useRef<HTMLDialogElement | null>(null);
  const [draftQuestion, setDraftQuestion] = useState<{
    game: number;
    discard: () => void;
  }>();
  const [iconBarOpen, setIconBarOpen] = useState(true);
  const [splitIcons, setSplitIcons] = useState(false);
  const workspaces = useMemo(() => new Map<number, Workspace>(), []);
  const surface = useRef<HTMLDivElement>(null);
  const [share, setShare] = useState(50);
  const [dropSide, setDropSide] = useState<Half>();
  // A save or a close reads changes that React may not have drawn yet.
  const newest = useRef<Shown>({ tabs: [], page: "Home", shownTab: undefined });
  const session = useMemo(
    () => boardSession(() => newest.current, setCheckpointProblem),
    [],
  );
  const change = useCallback(
    (next: Change) => {
      const before = newest.current;
      if (
        (next.type === "openDocument" || next.type === "openTab") &&
        !next.background &&
        document.querySelector("dialog[open][data-block-file-drop]")
      ) {
        next = { ...next, background: true };
      }
      newest.current = apply(before, next);
      if (next.type === "RestoreBoards") {
        for (const { game } of next.boards)
          workspaces.set(game, newWorkspace(false));
      } else if (next.type === "closeTab") {
        workspaces.delete(next.game);
      } else if (next.type === "openTab" && !workspaces.has(next.game)) {
        const origin = tabOrigin(before, next);
        const previous =
          origin === undefined ? undefined : workspaces.get(origin);
        if (next.replace !== undefined && previous) {
          workspaces.delete(next.replace);
          workspaces.set(next.game, previous);
        } else {
          const workspace = newWorkspace(next.source !== undefined, previous);
          const source = next.source ?? previous;
          if (source) {
            for (const { beside } of listedComponents)
              beside?.copySelection?.(source, workspace);
          }
          workspaces.set(next.game, workspace);
        }
      }
      setShown(newest.current);
      session.changed(before, next);
    },
    [session, workspaces],
  );
  const { tell, app, pages } = useMemo(() => {
    const heard: {
      [Notice in keyof Notices]?: (detail: Notices[Notice]) => void;
    } = {
      openPgn: ({ path }) => {
        for (const { component, app } of pages)
          component.page.openPgn?.(path, app);
      },
      deletedGame: (file) => change({ type: "deletedGame", ...file }),
      gameFileChanged: (changed) =>
        change({ type: "updateGameFile", ...changed }),
    };
    const openOnBoard: App["openOnBoard"] = (opened) =>
      change({ ...opened, type: "openTab" });
    const tell: App["tell"] = (notice, detail) => {
      heard[notice]?.(detail);
      for (const { component, app } of pages) {
        component.hears?.[notice]?.(detail, app);
      }
    };
    const app: App = { openOnBoard, tell };
    const pages: readonly Listed[] = components.flatMap((entry) =>
      "page" in entry
        ? [
            {
              component: entry,
              app: {
                ...app,
                showPage: () =>
                  change({
                    type: "showPage",
                    page:
                      entry.name === "Files" || entry.name === "Databases"
                        ? "Home"
                        : entry.name,
                  }),
                openDocument: (
                  path: string,
                  title: string,
                  background = false,
                ) =>
                  change({
                    type: "openDocument",
                    document: { page: entry.name, path, title },
                    background:
                      background ||
                      (entry.name === "Databases" &&
                        (newest.current.shownTab !== undefined ||
                          newest.current.page !== "Home")),
                  }),
                followSelection: () => {
                  const { page, documentPath, shownTab } = newest.current;
                  return () =>
                    page === newest.current.page &&
                    documentPath === newest.current.documentPath &&
                    shownTab === newest.current.shownTab &&
                    !document.querySelector(
                      "dialog[open][data-block-file-drop]",
                    );
                },
                renameDocument: (path: string, title: string) => {
                  const tab = newest.current.documents?.find(
                    (item) => item.path === path,
                  );
                  if (tab && title !== tab.title)
                    change({
                      type: "openDocument",
                      document: { ...tab, title },
                      background: true,
                    });
                },
                closeDocument: (path: string) =>
                  change({ type: "closeDocument", path }),
              },
            },
          ]
        : [],
    );
    return { tell, app, pages };
  }, [change]);
  const hasDraft = useCallback(
    (game: number, changedOnly = false) => {
      const board = workspaces.get(game);
      return (
        !!board &&
        listedComponents.some(({ beside }) =>
          beside?.hasDraft?.(board, changedOnly),
        )
      );
    },
    [workspaces],
  );
  const boards = useMemo<Boards>(
    () => ({
      change,
      now: (game) => newest.current.tabs.find((each) => each.game === game),
      selected: () => newest.current.shownTab,
      recentGames: () => newest.current.recentGames ?? [],
      protectCopy: (game) =>
        newest.current.asksToClose === game || hasDraft(game),
      saveTarget: () =>
        listedComponents
          .find(({ saveTarget }) => saveTarget !== undefined)
          ?.saveTarget?.(),
      app,
    }),
    [change, app, hasDraft],
  );
  const restoring = useRef<Promise<boolean> | undefined>(undefined);
  const restore = useCallback(() => {
    if (restoring.current !== undefined) return;
    setProblem(undefined);
    restoring.current = ask({ type: "RestoreBoards" }).then(
      (answer) => {
        change(answer);
        setProblem(answer.warning);
        return true;
      },
      (error: unknown) => {
        setProblem(`Cannot reopen your boards. ${String(error)}`);
        restoring.current = undefined;
        return false;
      },
    );
  }, [change]);

  useLayoutEffect(() => {
    let closing: AbortController | undefined;
    const leaveFocusedField = () => {
      const focused = document.activeElement;
      if (focused instanceof HTMLElement) focused.blur();
    };
    const onDrop = async (event: CustomEvent<Notices["pathsDropped"]>) => {
      if (!(await restoring.current) || document.body.inert) return;
      // Native drops bypass the browser's modal focus restrictions.
      if (document.querySelector("dialog[open][data-block-file-drop]")) return;
      leaveFocusedField();
      // Leave the board before reading, so the reply cannot unmount a new edit.
      change({ type: "showPage", page: "Home" });
      tell("pathsDropped", event.detail);
    };
    const close = async (discard: boolean) => {
      if (closing) {
        closing.abort();
        return;
      }
      closing = new AbortController();
      leaveFocusedField();
      document.body.inert = true;
      // Document shortcuts and an unfinished drag can still receive events outside the inert body.
      const input = new AbortController();
      for (const type of ["keydown", "mouseup", "touchend"]) {
        window.addEventListener(type, (event) => event.stopPropagation(), {
          capture: true,
          signal: input.signal,
        });
      }
      try {
        if (await restoring.current) {
          const drafts = discard
            ? []
            : newest.current.tabs.filter(({ game }) => hasDraft(game, true));
          // A confirmed comment can still be waiting for its answer from Rust.
          const pending = drafts.flatMap(
            ({ game }) => answersOnTheirWay(game) ?? [],
          );
          if (pending.length) {
            setWaiting("Waiting for board changes before quitting…");
            await Promise.all(pending);
            setWaiting(null);
          }
          const draft = drafts.find(({ game }) => hasDraft(game, true));
          if (draft) {
            setDraftQuestion({
              game: draft.game,
              discard: () => {
                setDraftQuestion(undefined);
                void close(true);
              },
            });
          } else {
            await session.quit(closing.signal, setWaiting);
            return;
          }
        }
      } catch (error) {
        setProblem(`Cannot save your boards before quitting. ${String(error)}`);
      }
      setWaiting(null);
      closing = undefined;
      document.body.inert = false;
      input.abort();
    };
    const requestQuit = () => {
      if (!draftDialog.current?.open) void close(false);
    };
    window.addEventListener("zobrist-close-requested", requestQuit);
    window.addEventListener("zobrist-file-drop", onDrop);
    restore();
    return () => {
      window.removeEventListener("zobrist-close-requested", requestQuit);
      window.removeEventListener("zobrist-file-drop", onDrop);
      session.cancel();
    };
  }, [change, hasDraft, restore, session, tell]);

  const restoreFocus = useRef<HTMLElement | null>(null);
  const rememberFocus = useCallback(() => {
    if (newest.current.asksToClose !== undefined) return;
    const field = document.activeElement;
    restoreFocus.current = field instanceof HTMLElement ? field : null;
  }, []);
  const requestClose = useCallback(
    (key: string | number) => {
      if (typeof key === "string") {
        change({ type: "closeDocument", path: key });
        return;
      }
      if (newest.current.asksToClose !== undefined) return;
      const board = document.querySelector(`main[data-game="${key}"]`);
      if (!board?.contains(restoreFocus.current)) restoreFocus.current = null;
      restoreFocus.current?.blur();
      void closeOrAsk(key, boards.now, change, () => hasDraft(key));
    },
    [boards, change, hasDraft],
  );

  useLayoutEffect(() => {
    const game = shown?.shownTab;
    if (
      game !== undefined &&
      document.activeElement?.closest("main[data-document], main[data-section]")
    ) {
      surface.current
        ?.querySelector<HTMLElement>(`main[data-game="${game}"]`)
        ?.focus({ preventScroll: true });
    }
  }, [shown?.shownTab]);

  useLayoutEffect(() => {
    function closeActive(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.altKey ||
        event.shiftKey ||
        !(event.ctrlKey || event.metaKey) ||
        event.key.toLowerCase() !== "w"
      )
        return;
      event.preventDefault();
      if (
        event.repeat ||
        event.isComposing ||
        document.body.inert ||
        document.querySelector("dialog[open], [role=menu]")
      )
        return;
      const current = newest.current;
      const key = current.shownTab ?? current.documentPath;
      rememberFocus();
      if (key !== undefined) requestClose(key);
    }
    window.addEventListener("keydown", closeActive);
    return () => window.removeEventListener("keydown", closeActive);
  }, [rememberFocus, requestClose]);

  if (shown === undefined) {
    return (
      <main className={startup}>
        {problem === undefined ? (
          <p role="status">Opening boards…</p>
        ) : (
          <>
            <p role="alert">{problem}</p>
            <button type="button" onClick={restore}>
              Retry
            </button>
          </>
        )}
      </main>
    );
  }
  const {
    tabs,
    page,
    shownTab,
    asksToClose,
    documents = [],
    documentPath,
  } = shown;
  const section = sectionEntry(sectionTab(shown));
  const tab = tabs.find(({ game }) => game === shownTab);
  const split = activeSplit(shown);
  const compact = split !== undefined;
  const sectionSelected = shownTab === undefined && documentPath === undefined;
  const pairedSection = split?.some((key) => key === sectionKey) ?? false;
  const sectionColumn = split?.[0] === sectionKey ? 1 : 3;
  const sectionVisible = sectionSelected || pairedSection;
  const sectionProps = {
    tabs,
    change,
    pages,
    column: pairedSection ? sectionColumn : undefined,
    onActivate:
      pairedSection && !sectionSelected && section
        ? () => change({ type: "showPage", page: section.page })
        : undefined,
  } as const;
  const splitAction: MenuAction = {
    name: compact ? "Single view" : "Split view",
    disabled:
      tabs.length === 0 || (tabs.length + documents.length < 2 && !section),
    run: () => change({ type: "toggleSplit" }),
  };
  const place = (key: TabKey, side: Half) =>
    change(
      typeof key === "number"
        ? { type: "placeTab", game: key, side }
        : key === sectionKey
          ? { type: "placeSection", side }
          : { type: "placeDocument", path: key, side },
    );
  const halfAt = ({ clientX, clientY }: PointerEvent) => {
    const bounds = surface.current?.getBoundingClientRect();
    if (
      !bounds ||
      clientX < bounds.left ||
      clientX > bounds.right ||
      clientY < bounds.top ||
      clientY > bounds.bottom
    )
      return;
    return clientX < bounds.left + bounds.width * (split ? share / 100 : 0.5)
      ? 0
      : 1;
  };
  const resize = (position: number) =>
    setShare(Math.max(25, Math.min(75, position)));

  return (
    <div className={frame}>
      {draftQuestion && (
        <dialog
          className={waitingLine}
          aria-labelledby="draft-message"
          data-block-file-drop=""
          ref={(dialog) => {
            draftDialog.current = dialog;
            if (dialog && !dialog.open) dialog.showModal();
          }}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (isSaveKey(event.nativeEvent)) event.preventDefault();
          }}
          onCancel={() => setDraftQuestion(undefined)}
        >
          <p id="draft-message">
            Quit and discard unfinished comments on all boards? If Notation is
            closed, reopen it from View.
          </p>
          <button
            type="button"
            className="actionButton"
            onClick={() => {
              setDraftQuestion(undefined);
              change({ type: "showTab", game: draftQuestion.game });
            }}
          >
            Keep editing
          </button>
          <button
            type="button"
            className="actionButton"
            onClick={draftQuestion.discard}
          >
            Discard and quit
          </button>
        </dialog>
      )}
      {waiting && (
        <dialog
          className={waitingLine}
          aria-labelledby="closing-message"
          ref={(dialog) => {
            if (dialog && !dialog.open) dialog.showModal();
          }}
          onCancel={(event) => event.preventDefault()}
        >
          <p role="status" id="closing-message">
            {waiting}
          </p>
        </dialog>
      )}
      {(problem || checkpointProblem) && (
        <p role="alert" className={problemLine}>
          {[problem, checkpointProblem].filter(Boolean).join(" ")}
        </p>
      )}
      <TopBar
        iconBarOpen={compact ? splitIcons : iconBarOpen}
        onToggleIconBar={() =>
          compact ? setSplitIcons(!splitIcons) : setIconBarOpen(!iconBarOpen)
        }
        section={section}
        onShowSection={(page) => change({ type: "showPage", page })}
        documents={documents}
        selectedDocument={shownTab === undefined ? documentPath : undefined}
        onShowDocument={(document) =>
          change({ type: "openDocument", document })
        }
        onCloseDocument={requestClose}
        split={split}
        splitAction={splitAction}
        onDragTab={(key, event) => {
          const side = halfAt(event);
          setDropSide(
            side !== undefined && splitFor(shown, key, side) ? side : undefined,
          );
        }}
        onPlaceTab={place}
        onDropTab={(key, event) => {
          const side = halfAt(event);
          setDropSide(undefined);
          if (side !== undefined) place(key, side);
        }}
        onCancelDrag={() => setDropSide(undefined)}
        tabs={tabs.map(({ game, picture }) => ({
          game,
          name: tabName(picture),
          unsaved: picture.unsaved,
        }))}
        shownTab={shownTab}
        asksToClose={asksToClose}
        onOpenTab={() => openTab(change)}
        onShowTab={(game) => change({ type: "showTab", game })}
        onBeforeTabPress={rememberFocus}
        onCloseTab={requestClose}
        onCloseWithoutSaving={(game) => closeTab(game, change)}
        onKeepTab={() => {
          change({ type: "keepTab" });
          if (asksToClose === shownTab)
            restoreFocus.current?.focus({ preventScroll: true });
          restoreFocus.current = null;
        }}
      />
      <IconBar
        open={compact ? splitIcons : iconBarOpen}
        currentPage={tab === undefined ? page : undefined}
        onChoose={(chosen) => change({ type: "showPage", page: chosen })}
      />
      <div
        ref={surface}
        className={workspaceArea}
        onPointerDownCapture={(event) => {
          if (!opensGameInBackground(event)) return;
          // Leave click and auxclick to the row without activating its pane
          // or sending a mousedown that blurs the current editor first.
          event.stopPropagation();
          event.preventDefault();
        }}
        style={{
          gridTemplateColumns: split
            ? `minmax(0, ${share}fr) var(--analysis-label-gap) minmax(0, ${100 - share}fr)`
            : undefined,
        }}
      >
        <PageArea
          {...sectionProps}
          active={sectionVisible && page === "Home"}
          page="Home"
        />
        {sectionVisible && page !== "Home" && (
          <PageArea {...sectionProps} page={page} />
        )}
        {documents.map((document) => {
          const selected =
            shownTab === undefined && documentPath === document.path;
          const paired = split?.some((key) => key === document.path);
          return (
            <PageArea
              key={document.path}
              active={selected || paired === true}
              column={
                paired ? (split?.[0] === document.path ? 1 : 3) : undefined
              }
              onActivate={
                paired && !selected
                  ? () => change({ type: "openDocument", document })
                  : undefined
              }
              documentPath={document.path}
              tabs={tabs}
              page={document.page}
              change={change}
              pages={pages}
            />
          );
        })}
        {(split ?? (tab ? [tab.game] : [])).map((game, index) => {
          if (typeof game !== "number") return null;
          const board = tabs.find((item) => item.game === game);
          const workspace = workspaces.get(game);
          return (
            board &&
            workspace && (
              <BoardWorkspace
                key={game}
                tab={board}
                workspace={workspace}
                side={split ? (index === 0 ? "A" : "B") : undefined}
                focused={game === shownTab}
                boards={boards}
                splitAction={splitAction}
                onCompare={() => setIconBarOpen(false)}
              />
            )
          );
        })}
        {split && (
          <input
            type="range"
            min={25}
            max={75}
            value={share}
            className={divider}
            aria-label="Board divider"
            aria-valuetext={`Left pane ${Math.round(share)}%`}
            title="Drag to resize. Double-click to even out."
            onChange={(event) => resize(event.currentTarget.valueAsNumber)}
            onPointerDown={(event) => {
              if (event.button !== 0) return;
              event.preventDefault();
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={(event) => {
              if (!event.currentTarget.hasPointerCapture(event.pointerId))
                return;
              const bounds = surface.current?.getBoundingClientRect();
              if (bounds)
                resize((100 * (event.clientX - bounds.left)) / bounds.width);
            }}
            onDoubleClick={() => setShare(50)}
          />
        )}
        {dropSide !== undefined && (
          <div
            className={target}
            style={{
              left: dropSide === 0 ? 0 : split ? `${share}%` : "50%",
              right: dropSide === 1 ? 0 : split ? `${100 - share}%` : "50%",
            }}
          >
            {dropSide === 0 ? "Place on left" : "Place on right"}
          </div>
        )}
      </div>
    </div>
  );
}
