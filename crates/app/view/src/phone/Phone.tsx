import { Plus, Redo2, Undo2 } from "lucide-react";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Board } from "../board/Board";
import { boardSession } from "../board/boardSession";
import { GameBoard } from "../board/GameBoard";
import {
  apply,
  type Change,
  gameOf,
  openTab,
  type Shown,
  type Tab,
} from "../board/tabs";
import {
  type App,
  BoardIdentity,
  ShowOnBoard,
  StartFaceTasks,
} from "../component";
import { components } from "../components/list";
import { IconButton } from "../controls/IconButton";
import type { LineStep } from "../generated/LineStep";
import { ask, errorText } from "../ipc";
import styles from "./Phone.module.css";

const { phone, bar, board, engine, notation, message, question } = styles;

/** The faces that a phone shows under the board, by the names of their components. */
export const phoneFaces = ["Engines", "Notation"] as const;

function faceNamed(name: (typeof phoneFaces)[number]) {
  const found = components.find((component) => component.name === name);
  if (!found || !("beside" in found))
    throw new Error(`The component ${name} has no face.`);
  return found.beside.view;
}
const EngineFace = faceNamed("Engines");
const NotationFace = faceNamed("Notation");

/** Nothing on a phone hears the notices of the desktop window or opens a second board. */
const app: App = { openOnBoard: () => {}, tell: () => {} };

/** The one board of the phone, with the engine and the notation under it. */
export function Phone() {
  const [shown, setShown] = useState<Shown>({
    tabs: [],
    page: "Home",
    shownTab: undefined,
  });
  const [problem, setProblem] = useState<string>();
  // A change can come before React has drawn the one before it.
  const newest = useRef(shown);
  const session = useMemo(
    () => boardSession(() => newest.current, setProblem),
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
  const opening = useRef(false);
  const open = useCallback(async () => {
    if (opening.current) return;
    opening.current = true;
    try {
      const restored = await ask({ type: "RestoreBoards" });
      change(restored);
      if (restored.warning) setProblem(restored.warning);
      const [kept] = restored.boards;
      if (newest.current.shownTab === undefined) {
        if (kept) change({ type: "showTab", game: kept.game });
        else await openTab(change);
      }
    } catch (error) {
      setProblem(`Cannot open the board. ${errorText(error)}`);
    }
  }, [change]);
  useLayoutEffect(() => void open(), [open]);

  const tab = shown.tabs.find(({ game }) => game === shown.shownTab);
  const startAgain = async (old: Tab) => {
    try {
      await openTab(change);
      change({ type: "closeTab", game: old.game });
      await ask({ type: "CloseGame", game: old.game });
    } catch (error) {
      setProblem(`Cannot start a new game. ${errorText(error)}`);
    }
  };
  return (
    <main className={phone}>
      {problem && (
        <p className={message} role="alert">
          {problem}
        </p>
      )}
      {tab && (
        <PhoneBoard
          key={tab.game}
          tab={tab}
          change={change}
          startAgain={() => startAgain(tab)}
        />
      )}
    </main>
  );
}

function PhoneBoard({
  tab,
  change,
  startAgain,
}: {
  tab: Tab;
  change: (change: Change) => void;
  startAgain: () => Promise<void>;
}) {
  const { picture } = tab;
  const game = useMemo(
    () => gameOf({ game: tab.game, picture }, change),
    [tab.game, picture, change],
  );
  const identity = useMemo(() => ({}), []);
  const [bottomSide, setBottomSide] = useState(tab.bottomSide);
  const [preview, setPreview] = useState<LineStep>();
  const [asking, setAsking] = useState(false);
  const turn = {
    name: "Turn the board",
    run: () => setBottomSide(bottomSide === "white" ? "black" : "white"),
  };
  return (
    <BoardIdentity value={identity}>
      <header className={bar}>
        <h1>zobrist</h1>
        <IconButton
          name="Undo"
          icon={Undo2}
          disabled={!picture.canUndo}
          onClick={() => game.edit({ type: "Undo" })}
        />
        <IconButton
          name="Redo"
          icon={Redo2}
          disabled={!picture.canRedo}
          onClick={() => game.edit({ type: "Redo" })}
        />
        <IconButton
          name="New game"
          icon={Plus}
          disabled={picture.notation.length === 0}
          onClick={() => setAsking(true)}
        />
      </header>
      <section className={board} aria-label="Board">
        <GameBoard
          picture={picture}
          bottomSide={bottomSide}
          flip={turn}
          focused
          goTo={(place) => game.edit({ type: "GoTo", place })}
        >
          <Board
            focused
            inert={false}
            picture={picture}
            preview={preview}
            repertoire={undefined}
            bottomSide={bottomSide}
            onFlip={turn.run}
            onMove={(move) => game.edit({ type: "PlayMove", ...move })}
            onShapes={(shapes) => game.edit({ type: "SetShapes", ...shapes })}
          />
        </GameBoard>
      </section>
      <ShowOnBoard value={setPreview}>
        <div className={engine}>
          <StartFaceTasks value={false}>
            <EngineFace game={game} app={app} focused={false} />
          </StartFaceTasks>
        </div>
      </ShowOnBoard>
      <section className={notation} aria-label="Notation">
        <NotationFace game={game} app={app} focused={!asking} />
      </section>
      {asking && (
        <dialog
          className={question}
          aria-labelledby="new-game-question"
          ref={(dialog) => {
            if (dialog && !dialog.open) dialog.showModal();
          }}
          onCancel={() => setAsking(false)}
        >
          <p id="new-game-question">
            Start a new game? The moves of this one are deleted.
          </p>
          <div>
            <button
              type="button"
              className="actionButton"
              onClick={() => setAsking(false)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="actionButton"
              onClick={() => {
                setAsking(false);
                void startAgain();
              }}
            >
              New game
            </button>
          </div>
        </dialog>
      )}
    </BoardIdentity>
  );
}
