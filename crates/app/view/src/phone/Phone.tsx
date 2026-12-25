import { Database, Plus, Redo2, Save, Undo2 } from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Board } from "../board/Board";
import { boardSession } from "../board/boardSession";
import { GameBoard } from "../board/GameBoard";
import {
  apply,
  type Change,
  canSave,
  gameOf,
  openTab,
  type Shown,
  save,
  savesInPlace,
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
import { hasDraft } from "../controls/Notation";
import type { DatabaseEntry } from "../generated/DatabaseEntry";
import type { DatabaseGameTarget } from "../generated/DatabaseGameTarget";
import type { GamePicture } from "../generated/GamePicture";
import type { LineStep } from "../generated/LineStep";
import { ask, errorText } from "../ipc";
import { DatabaseList, GameList, useDatabases } from "./Databases";
import styles from "./Phone.module.css";
import { PositionSearch } from "./PositionSearch";
import { SaveGame, saveMessage } from "./SaveGame";

const { phone, bar, board, engine, choice, notation, message, question } =
  styles;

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

type Page = "Databases" | "Save game" | DatabaseEntry;

/** The pages over the board. The back key of the system closes the last one. */
function usePages() {
  const [pages, setPages] = useState<readonly Page[]>([]);
  // An import can open a page long after the player left the one where it began.
  const newest = useRef(pages);
  const show = useCallback((next: readonly Page[]) => {
    newest.current = next;
    setPages(next);
  }, []);
  useEffect(() => {
    history.replaceState(0, "");
    const goBack = ({ state }: PopStateEvent) =>
      show(newest.current.slice(0, Number(state)));
    addEventListener("popstate", goBack);
    return () => removeEventListener("popstate", goBack);
  }, [show]);
  return {
    pages,
    open: (page: Page) => {
      if (newest.current.at(-1) === page) return;
      show([...newest.current, page]);
      history.pushState(newest.current.length, "");
    },
    back: () => history.back(),
    // Going no step back would load the page again.
    toBoard: () => {
      if (pages.length > 0) history.go(-pages.length);
    },
  };
}

/** Whether the board has no game yet. A saved game stays one without its moves. */
export const isUntouched = (
  picture: Pick<GamePicture, "file" | "databaseNumber" | "notation">,
) => picture.notation.length === 0 && !savesInPlace(picture);

/** Whether another game on the board would delete what the player entered there. */
export const wouldLose = (
  picture: Parameters<typeof isUntouched>[0] & Pick<GamePicture, "unsaved">,
  identity: object,
) => (picture.unsaved && !isUntouched(picture)) || hasDraft(identity, true);

/** What the player can put under the board. */
const belowBoard = ["Notation", "Position search"] as const;

type Asked = { question: string; answer: string; run: () => void };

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
  /** The notation keeps an unfinished comment under this object, so each game has its own. */
  const identity = useMemo(() => ({ game: tab?.game }), [tab?.game]);
  const { pages, open: openPage, back, toBoard } = usePages();
  const databases = useDatabases(() => openPage("Databases"));
  const [asked, setAsked] = useState<Asked>();
  const replace = async (openNext: () => Promise<unknown>, failed: string) => {
    setProblem(undefined);
    try {
      const old = newest.current.shownTab;
      await openNext();
      if (old === undefined) return;
      change({ type: "closeTab", game: old });
      await ask({ type: "CloseGame", game: old });
    } catch (error) {
      setProblem(`${failed} ${errorText(error)}`);
    }
  };
  /** Asks before it deletes what the player entered. */
  const unlessLost = (question: string, answer: string, run: () => void) => {
    if (tab && wouldLose(tab.picture, identity))
      setAsked({ question, answer, run });
    else run();
  };
  const startAgain = () =>
    unlessLost(
      "Start a new game? The moves and comments of this one are deleted.",
      "New game",
      () => void replace(() => openTab(change), "Cannot start a new game."),
    );
  /** A game takes the place of the one on the board, because a phone has one board. */
  const openGame = (databaseTarget: DatabaseGameTarget) => {
    const run = () =>
      void replace(async () => {
        const { answer } = await ask({
          type: "OpenDatabaseGame",
          ...databaseTarget,
        });
        if (answer.type === "Refusal")
          throw new Error(answer.system ?? "It is no longer there.");
        change({ ...answer, type: "openTab", databaseTarget });
        toBoard();
      }, "Cannot open the game.");
    unlessLost(
      "Open this game? The moves and comments of the game on the board are deleted.",
      "Open game",
      run,
    );
  };
  const tabNow = (game: number) =>
    newest.current.tabs.find((tab) => tab.game === game);
  /** A game without a place in a database gets one on its own page. */
  const saveGame = async ({ game, picture }: Tab) => {
    setProblem(undefined);
    try {
      await save(game, "Save", undefined, tabNow, change);
      if (!savesInPlace(picture)) return openPage("Save game");
      const saved = tabNow(game);
      setProblem(saved && saveMessage(saved));
    } catch (error) {
      setProblem(errorText(error));
    }
  };
  const shownPage = pages.at(-1);
  return (
    <>
      <main className={phone} inert={shownPage !== undefined}>
        {tab && (
          <PhoneBoard
            key={tab.game}
            tab={tab}
            identity={identity}
            databases={databases}
            openGame={openGame}
            change={change}
            focused={!asked && !shownPage}
            startAgain={startAgain}
            openDatabases={() => openPage("Databases")}
            save={() => void saveGame(tab)}
          />
        )}
      </main>
      {shownPage === "Databases" && (
        <DatabaseList state={databases} back={back} open={openPage} />
      )}
      {shownPage === "Save game" && tab && (
        <SaveGame
          tab={tab}
          tabNow={tabNow}
          change={change}
          state={databases}
          back={back}
        />
      )}
      {typeof shownPage === "object" && (
        <GameList
          key={shownPage.path}
          database={shownPage}
          back={back}
          open={(number) => openGame({ path: shownPage.path, number })}
        />
      )}
      {problem && (
        <p className={message} role="alert">
          {problem}
        </p>
      )}
      {asked && <Question {...asked} close={() => setAsked(undefined)} />}
    </>
  );
}

function Question({
  question: text,
  answer,
  run,
  close,
}: Asked & { close: () => void }) {
  return (
    <dialog
      className={question}
      aria-labelledby="question"
      ref={(dialog) => {
        if (dialog && !dialog.open) dialog.showModal();
      }}
      onCancel={close}
    >
      <p id="question">{text}</p>
      <div>
        <button type="button" className="actionButton" onClick={close}>
          Cancel
        </button>
        <button
          type="button"
          className="actionButton"
          onClick={() => {
            close();
            run();
          }}
        >
          {answer}
        </button>
      </div>
    </dialog>
  );
}

function PhoneBoard({
  tab,
  identity,
  databases: { databases, load, searched, search },
  openGame,
  change,
  focused,
  startAgain,
  openDatabases,
  save,
}: {
  tab: Tab;
  identity: object;
  databases: ReturnType<typeof useDatabases>;
  openGame: (target: DatabaseGameTarget) => void;
  change: (change: Change) => void;
  focused: boolean;
  startAgain: () => void;
  openDatabases: () => void;
  save: () => void;
}) {
  const { picture } = tab;
  const game = useMemo(
    () => gameOf({ game: tab.game, picture }, change),
    [tab.game, picture, change],
  );
  const [bottomSide, setBottomSide] = useState(tab.bottomSide);
  const [below, setBelow] = useState<(typeof belowBoard)[number]>("Notation");
  const [preview, setPreview] = useState<LineStep>();
  const turn = {
    name: "Turn the board",
    run: () => setBottomSide(bottomSide === "white" ? "black" : "white"),
  };
  return (
    <BoardIdentity value={identity}>
      <header className={bar}>
        <h1>zobrist</h1>
        <IconButton name="Databases" icon={Database} onClick={openDatabases} />
        <IconButton
          name="Save"
          icon={Save}
          disabled={!canSave(picture, "Save") || isUntouched(picture)}
          onClick={save}
        />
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
          disabled={isUntouched(picture)}
          onClick={startAgain}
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
            bottomSide={bottomSide}
            onFlip={turn.run}
            onMove={(move) => game.edit({ type: "PlayMove", ...move })}
            onShapes={(shapes) => game.edit({ type: "SetShapes", ...shapes })}
          />
        </GameBoard>
      </section>
      <ShowOnBoard value={setPreview}>
        {/* Hidden, a running analysis goes on. The search needs the room on a small screen. */}
        <div className={engine} hidden={below === "Position search"}>
          <StartFaceTasks value={false}>
            <EngineFace game={game} app={app} focused={false} />
          </StartFaceTasks>
        </div>
      </ShowOnBoard>
      <fieldset className={choice} aria-label="Below the board">
        {belowBoard.map((name) => (
          <button
            key={name}
            type="button"
            aria-pressed={below === name}
            onClick={() => {
              setBelow(name);
              if (name === "Position search") void load();
            }}
          >
            {name}
          </button>
        ))}
      </fieldset>
      <section className={notation} aria-label={below}>
        {below === "Notation" && (
          <NotationFace game={game} app={app} focused={focused} />
        )}
        {below === "Position search" && (
          <PositionSearch
            game={game}
            databases={databases}
            path={searched}
            choose={search}
            open={openGame}
          />
        )}
      </section>
    </BoardIdentity>
  );
}
