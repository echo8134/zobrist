import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { BoardPage, type Boards } from "../board/BoardPage";
import { boardSession } from "../board/boardSession";
import {
  apply,
  type Change,
  closeOrAsk,
  closeTab,
  openTab,
  type Shown,
  tabName,
} from "../board/tabs";
import type { App, Component, Notices } from "../component";
import { components } from "../components/list";
import { ask } from "../ipc";
import styles from "./Frame.module.css";
import { IconBar } from "./IconBar";
import { type PaneName, placed, startLayout } from "./layout";
import { type Listed, PageArea } from "./PageArea";
import { TilesPage } from "./TilesPage";
import { TopBar } from "./TopBar";
import { startTiling } from "./tiles";

declare global {
  interface WindowEventMap {
    "zobrist-file-drop": CustomEvent<Notices["pathsDropped"]>;
  }
}

const { frame, startup, waiting: waitingLine, problem: problemLine } = styles;

const listedComponents: readonly Component[] = components;
const faces = placed(startLayout);

export function Frame() {
  const [shown, setShown] = useState<Shown>();
  const [problem, setProblem] = useState<string>();
  const [waiting, setWaiting] = useState<string | null>(null);
  const [checkpointProblem, setCheckpointProblem] = useState<string>();
  const [iconBarOpen, setIconBarOpen] = useState(true);
  const [openPanes, setOpenPanes] = useState<ReadonlySet<PaneName>>(
    () => new Set(["Comments"]),
  );
  const [tiling, setTiling] = useState(startTiling);
  function togglePane(name: PaneName) {
    setOpenPanes((current) => {
      const next = new Set(current);
      if (current.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  }
  // A save or a close reads changes that React may not have drawn yet.
  const newest = useRef<Shown>({ tabs: [], page: "Home", shownTab: undefined });
  const session = useMemo(
    () => boardSession(() => newest.current, setCheckpointProblem),
    [],
  );
  const change = useCallback(
    (next: Change) => {
      const before = newest.current;
      newest.current = apply(before, next);
      setShown(newest.current);
      session.changed(before, next);
    },
    [session],
  );
  const { tell, app, pages } = useMemo(() => {
    const heard: {
      [Notice in keyof Notices]?: (detail: Notices[Notice]) => void;
    } = {
      gameFileChanged: (changed) =>
        change({ type: "updateGameFile", ...changed }),
    };
    const openOnBoard: App["openOnBoard"] = ({ game, picture }) =>
      change({ type: "openTab", game, picture });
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
                showPage: () => change({ type: "showPage", page: entry.name }),
              },
            },
          ]
        : [],
    );
    return { tell, app, pages };
  }, [change]);
  const boards = useMemo<Boards>(
    () => ({
      change,
      now: (game) => newest.current.tabs.find((each) => each.game === game),
      saveTarget: () =>
        listedComponents
          .find(({ saveTarget }) => saveTarget !== undefined)
          ?.saveTarget?.(),
      app,
    }),
    [change, app],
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
      leaveFocusedField();
      tell("pathsDropped", event.detail);
    };
    const close = async () => {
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
          await session.quit(closing.signal, setWaiting);
          return;
        }
      } catch (error) {
        setProblem(`Cannot save your boards before quitting. ${String(error)}`);
      }
      setWaiting(null);
      closing = undefined;
      document.body.inert = false;
      input.abort();
    };
    window.addEventListener("zobrist-close-requested", close);
    window.addEventListener("zobrist-file-drop", onDrop);
    restore();
    return () => {
      window.removeEventListener("zobrist-close-requested", close);
      window.removeEventListener("zobrist-file-drop", onDrop);
      session.cancel();
    };
  }, [change, restore, session, tell]);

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
  const { tabs, page, shownTab, asksToClose } = shown;
  const tab = tabs.find(({ game }) => game === shownTab);

  return (
    <div className={frame}>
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
        iconBarOpen={iconBarOpen}
        onToggleIconBar={() => setIconBarOpen(!iconBarOpen)}
        tabs={tabs.map(({ game, picture }) => ({
          game,
          name: tabName(picture),
          unsaved: picture.unsaved,
        }))}
        shownTab={shownTab}
        asksToClose={asksToClose}
        onOpenTab={() => openTab(change)}
        onShowTab={(game) => change({ type: "showTab", game })}
        onCloseTab={(game) => closeOrAsk(game, boards.now, change)}
        onCloseWithoutSaving={(game) => closeTab(game, change)}
        onKeepTab={() => change({ type: "keepTab" })}
      />
      <IconBar
        open={iconBarOpen}
        currentPage={tab === undefined ? page : undefined}
        onChoose={(chosen) => change({ type: "showPage", page: chosen })}
      />
      {tab === undefined ? (
        page === "Tiles" ? (
          <TilesPage tiling={tiling} onChange={setTiling} />
        ) : (
          <PageArea page={page} change={change} pages={pages} />
        )
      ) : (
        <BoardPage
          key={tab.game}
          tab={tab}
          boards={boards}
          faces={faces.map(({ name, beside }) => ({
            name,
            beside,
            pane:
              name === "Notation"
                ? undefined
                : {
                    checked: openPanes.has(name),
                    toggle: () => togglePane(name),
                  },
          }))}
        />
      )}
    </div>
  );
}
