import { Database, Files, Plus, Redo2, Save, Undo2, User } from "lucide-react";
import {
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Board } from "../board/Board";
import { boardSession } from "../board/boardSession";
import { useLeaveField } from "../board/fields";
import { GameBoard } from "../board/GameBoard";
import { GameDataForm } from "../board/GameDataForm";
import {
  apply,
  type Change,
  canSave,
  gameOf,
  openTab,
  refusedSaveLine,
  type SaveTool,
  type Shown,
  save,
  setTag,
  type Tab,
} from "../board/tabs";
import {
  Answered,
  type App,
  BoardIdentity,
  type Component,
  ShowOnBoard,
  Site,
  StartFaceTasks,
} from "../component";
import { components } from "../components/list";
import { IconButton } from "../controls/IconButton";
import { hasDraft } from "../controls/Notation";
import type { DatabaseEntry } from "../generated/DatabaseEntry";
import type { DatabaseGameTarget } from "../generated/DatabaseGameTarget";
import type { EditableTag } from "../generated/EditableTag";
import type { GamePicture } from "../generated/GamePicture";
import type { LineStep } from "../generated/LineStep";
import { ask, errorText } from "../ipc";
import { AccountPage } from "./Account";
import { DatabaseList, GameList, useDatabases } from "./Databases";
import { FileList } from "./Files";
import styles from "./Phone.module.css";
import { PositionSearch } from "./PositionSearch";

const {
  phone,
  bar,
  board,
  engine,
  choice,
  notation,
  message,
  question,
  refusedSave,
} = styles;

/** The faces that a phone shows under the board, by the names of their components. */
export const phoneFaces = ["Engines", "Notation"] as const;

const listed: readonly Component[] = components;
/** Nothing for a component that the web app leaves out of its list. */
const faceNamed = (wanted: (typeof phoneFaces)[number]) =>
  listed.find(({ name }) => name === wanted)?.beside?.view;
const EngineFace = faceNamed("Engines");
const NotationFace = faceNamed("Notation");

/** Nothing on a phone hears the notices of the desktop window or opens a second board. */
const app: App = { openOnBoard: () => {}, tell: () => {} };

type Page = "Databases" | "Files" | "Account" | DatabaseEntry;

/** The pages over the board. The back key of the system closes the last one. */
function usePages() {
  const [pages, setPages] = useState<readonly Page[]>([]);
  useEffect(() => {
    history.replaceState(0, "");
    const goBack = ({ state }: PopStateEvent) =>
      setPages((open) => open.slice(0, Number(state)));
    addEventListener("popstate", goBack);
    return () => removeEventListener("popstate", goBack);
  }, []);
  return {
    pages,
    open: (page: Page) => {
      history.pushState(pages.length + 1, "");
      setPages([...pages, page]);
    },
    back: () => history.back(),
    // Going no step back would load the page again.
    toBoard: () => {
      if (pages.length > 0) history.go(-pages.length);
    },
  };
}

/** Whether another game on the board would delete what the player entered there. */
export const wouldLose = (
  { unsaved, notation }: Pick<GamePicture, "unsaved" | "notation">,
  identity: object,
) => (unsaved && notation.length > 0) || hasDraft(identity, true);

/** What the player can put under the board. */
const belowBoard = ["Notation", "Position search"] as const;

type Asked = { question: string; answer: string; run: () => void };

/** Where a game without a file goes, as the frame of the desktop asks for it. */
const saveTarget = () =>
  listed.find((component) => component.saveTarget)?.saveTarget?.();

/**
 * The one board of the phone, with the engine and the notation under it. The app for phones keeps
 * its game by itself. The web app `saves` games as files of the player.
 */
export function Phone({ saves = false }: { saves?: boolean }) {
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
  const answered = use(Answered);
  const site = use(Site);
  const databases = useDatabases();
  const [asked, setAsked] = useState<Asked>();
  const replace = async (openNext: () => Promise<unknown>, failed: string) => {
    setProblem(undefined);
    try {
      const old = newest.current.shownTab;
      await openNext();
      // Rust and the web app answer with the open game when it is that one again.
      if (old === undefined || old === newest.current.shownTab) return;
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
  /** Only the changes are lost of a game that has a file. */
  const lost = (deleted: string) =>
    tab?.picture.file ? "Your unsaved changes are deleted." : deleted;
  const startAgain = () =>
    unlessLost(
      `Start a new game? ${lost("The moves and comments of this one are deleted.")}`,
      "New game",
      () => void replace(() => openTab(change), "Cannot start a new game."),
    );
  const askToOpen = (run: () => void) =>
    unlessLost(
      `Open this game? ${lost("The moves and comments of the game on the board are deleted.")}`,
      "Open game",
      run,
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
    askToOpen(run);
  };
  const showGame = (game: number) => {
    change({ type: "showTab", game });
    toBoard();
  };
  const openFile = (path: string) => {
    const open = shown.tabs.find(({ picture }) => picture.file?.path === path);
    if (open) return showGame(open.game);
    askToOpen(
      () =>
        void replace(async () => {
          const { answer } = await ask({ type: "OpenGame", path, number: 1 });
          if (answer.type === "Refusal")
            throw new Error(answer.system ?? "It is no longer there.");
          change({ ...answer, type: "openTab" });
          toBoard();
        }, "Cannot open the game."),
    );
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
            openDatabases={
              answered("ListDatabaseGames")
                ? () => openPage("Databases")
                : undefined
            }
            openFiles={
              saves || shown.tabs.length > 1
                ? () => openPage("Files")
                : undefined
            }
            openAccount={site && (() => openPage("Account"))}
            saveGame={
              saves
                ? (tool, fields) =>
                    save(
                      tab.game,
                      tool,
                      saveTarget(),
                      (game) =>
                        newest.current.tabs.find((open) => open.game === game),
                      change,
                      fields,
                    )
                : undefined
            }
          />
        )}
      </main>
      {shownPage === "Databases" && (
        <DatabaseList state={databases} back={back} open={openPage} />
      )}
      {shownPage === "Files" && (
        <FileList
          shown={shown}
          saved={saves}
          back={back}
          show={showGame}
          open={openFile}
        />
      )}
      {shownPage === "Account" && site && (
        <AccountPage site={site} back={back} />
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
  openFiles,
  openAccount,
  saveGame,
}: {
  tab: Tab;
  identity: object;
  databases: ReturnType<typeof useDatabases>;
  openGame: (target: DatabaseGameTarget) => void;
  change: (change: Change) => void;
  focused: boolean;
  startAgain: () => void;
  /** Without them the phone shows no way to these pages. */
  openDatabases: (() => void) | undefined;
  openFiles: (() => void) | undefined;
  openAccount: (() => void) | undefined;
  saveGame:
    | ((
        tool: SaveTool,
        fields?: Partial<Record<EditableTag, string>>,
      ) => Promise<boolean>)
    | undefined;
}) {
  const { picture } = tab;
  const answered = use(Answered);
  useLeaveField(focused);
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
  const refused = tab.refusedSave && (
    <p className={refusedSave} role="alert">
      {refusedSaveLine(tab.refusedSave)}{" "}
      {saveGame && tab.gameData === "closed" && (
        <button
          type="button"
          className="actionButton"
          onClick={() => void saveGame("SaveAsNewGame")}
        >
          Save as a new game
        </button>
      )}
    </p>
  );
  return (
    <BoardIdentity value={identity}>
      <header className={bar}>
        <h1>zobrist</h1>
        {openFiles && (
          <IconButton name="Files" icon={Files} onClick={openFiles} />
        )}
        {openDatabases && (
          <IconButton
            name="Databases"
            icon={Database}
            onClick={openDatabases}
          />
        )}
        {saveGame && (
          <IconButton
            name="Save"
            icon={Save}
            disabled={!canSave(picture, "Save")}
            onClick={() => void saveGame("Save")}
          />
        )}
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
          onClick={startAgain}
        />
        {openAccount && (
          <IconButton name="Account" icon={User} onClick={openAccount} />
        )}
      </header>
      {tab.gameData === "closed" && refused}
      {saveGame && tab.gameData !== "closed" && (
        <GameDataForm
          mode={tab.gameData}
          picture={picture}
          onSetTag={(tag, text) => setTag(game, tag, text)}
          onSetResult={(result) => game.edit({ type: "SetResult", result })}
          source={picture.file?.path ?? picture.database}
          target={picture.file?.path ?? saveTarget()}
          onSave={async (_, fields) =>
            void (await saveGame("ConfirmSave", fields))
          }
          onClose={() =>
            change({ type: "setGameData", game: tab.game, gameData: "closed" })
          }
        >
          {refused}
        </GameDataForm>
      )}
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
        {/* Hidden, a running analysis goes on. The search needs the room on a small screen. */}
        {EngineFace && (
          <div className={engine} hidden={below === "Position search"}>
            <StartFaceTasks value={false}>
              <EngineFace game={game} app={app} focused={false} />
            </StartFaceTasks>
          </div>
        )}
      </ShowOnBoard>
      {answered("SearchDatabasePosition") && (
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
      )}
      <section className={notation} aria-label={below}>
        {below === "Notation" && NotationFace && (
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
