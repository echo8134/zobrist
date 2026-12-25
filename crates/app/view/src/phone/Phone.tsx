import {
  Database,
  Ellipsis,
  Files,
  Plus,
  Redo2,
  Save,
  Undo2,
} from "lucide-react";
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
  StartFaceTasks,
} from "../component";
import { components } from "../components/list";
import { IconButton } from "../controls/IconButton";
import iconButtons from "../controls/IconButton.module.css";
import { Menu, type MenuAction } from "../controls/Menu";
import { hasDraft } from "../controls/Notation";
import type { CloudGameTarget } from "../generated/CloudGameTarget";
import type { DatabaseEntry } from "../generated/DatabaseEntry";
import type { DatabaseGameTarget } from "../generated/DatabaseGameTarget";
import type { EditableTag } from "../generated/EditableTag";
import type { GamePicture } from "../generated/GamePicture";
import type { LineStep } from "../generated/LineStep";
import { answersOnTheirWay, ask, errorText } from "../ipc";
import { CloudSearch, cloudRefusals, useCloud } from "./CloudSearch";
import { DatabaseList, GameList, useDatabases } from "./Databases";
import { EarlierStates } from "./EarlierStates";
import { FileList } from "./Files";
import { PastePgn } from "./PastePgn";
import styles from "./Phone.module.css";
import { PositionSearch } from "./PositionSearch";

const {
  phone,
  sideways,
  bar,
  more,
  board,
  engine,
  choice,
  notation,
  message,
  question,
  refusedSave,
  hint,
} = styles;
const { iconButton } = iconButtons;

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

type Page =
  | "Databases"
  | "Files"
  | "Paste PGN"
  | { statesOf: string }
  | DatabaseEntry;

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
    const goBack = ({ state }: PopStateEvent) => {
      const steps = Number(state) - newest.current.length;
      // A browser can go forward again, but the page of that step is gone.
      if (steps > 0) history.go(-steps);
      else show(newest.current.slice(0, Number(state)));
    };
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
    // The player can have gone back before an answer came. Going no step back would load the page
    // again, and one too many would leave the app.
    toBoard: () => {
      const steps = newest.current.length;
      show([]);
      if (steps > 0) history.go(-steps);
    },
  };
}

/** Whether another game on the board would delete what the player entered there. */
export const wouldLose = (
  { unsaved, notation }: Pick<GamePicture, "unsaved" | "notation">,
  identity: object,
) => (unsaved && notation.length > 0) || hasDraft(identity, true);

/** What the player can put under the board. */
const belowBoard = ["Notation", "Position search", "Cloud"] as const;

type Asked = { question: string; answer: string; run: () => void };

/** Where a game without a file goes, as the frame of the desktop asks for it. */
const saveTarget = listed.find((component) => component.saveTarget)?.saveTarget;

async function pgnOf(game: number) {
  await answersOnTheirWay(game);
  const answer = await ask({ type: "GamePgn", game });
  if ("error" in answer) throw new Error(answer.error);
  if (answer.text === null) throw new Error("There is no PGN to copy.");
  return answer.text;
}

/**
 * The one board of the phone, with the engine and the notation under it. The app for phones keeps
 * its game by itself. The web app is `inBrowser`, where the player has an account with files and
 * the Cloud. It shows what it can answer of them.
 */
export function Phone({ inBrowser = false }: { inBrowser?: boolean }) {
  const [shown, setShown] = useState<Shown>({
    tabs: [],
    page: "Home",
    shownTab: undefined,
  });
  const [problem, setProblem] = useState<string>();
  /** What the player must not miss, so it stays until they close it. */
  const [warning, setWarning] = useState<string>();
  const left = useRef(false);
  useEffect(() => {
    left.current = false;
    return () => {
      left.current = true;
    };
  }, []);
  // A change can come before React has drawn the one before it.
  const newest = useRef(shown);
  const session = useMemo(
    () => boardSession(() => newest.current, setProblem),
    [],
  );
  const change = useCallback(
    (next: Change) => {
      // The frame of a wide window can have taken over before an answer came.
      if (left.current) return;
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
      if (restored.warning)
        (inBrowser ? setWarning : setProblem)(restored.warning);
      const [kept] = restored.boards;
      if (newest.current.shownTab === undefined) {
        if (kept) change({ type: "showTab", game: kept.game });
        else await openTab(change);
      }
    } catch (error) {
      setProblem(`Cannot open the board. ${errorText(error)}`);
    }
  }, [change, inBrowser]);
  useLayoutEffect(() => void open(), [open]);

  const tab = shown.tabs.find(({ game }) => game === shown.shownTab);
  /** The notation keeps an unfinished comment under this object, so each game keeps its own. */
  const identities = useMemo(() => new Map<number | undefined, object>(), []);
  const identityOf = (game: number | undefined) => {
    const identity = identities.get(game) ?? { game };
    identities.set(game, identity);
    return identity;
  };
  const identity = identityOf(tab?.game);
  /** Tells later whether the player has gone on with the game since. */
  const watchGame = (game: number) => {
    const state = () => {
      const open = newest.current.tabs.find((other) => other.game === game);
      const draft = hasDraft(identityOf(game), true);
      return `${open?.picture.editRevision} ${draft}`;
    };
    const before = state();
    return () => state() !== before;
  };
  const { pages, open: openPage, back, toBoard } = usePages();
  const answered = use(Answered);
  const saves = inBrowser && !!saveTarget && answered("SaveGameAs");
  const lists = inBrowser && answered("GetFileCollection");
  const databases = useDatabases(() => openPage("Databases"));
  const cloud = useCloud();
  const [asked, setAsked] = useState<Asked>();
  const replace = async (openNext: () => Promise<unknown>, failed: string) => {
    setProblem(undefined);
    setWarning(undefined);
    try {
      const old = newest.current.shownTab;
      const wentOn = old !== undefined && watchGame(old);
      await openNext();
      // Rust and the web app answer with the open game when it is that one again.
      if (!wentOn || old === newest.current.shownTab) return;
      // The website can answer late. What the player entered since stays open under Files.
      if (inBrowser && wentOn()) return;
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
  const latestCloudGame = useRef(0);
  const openCloudGame = (target: CloudGameTarget) =>
    askToOpen(
      () =>
        void replace(async () => {
          latestCloudGame.current += 1;
          const request = latestCloudGame.current;
          const { answer: prepared } = await ask({
            type: "PrepareCloudGame",
            ...target,
          });
          // The player has tapped another game since.
          if (request !== latestCloudGame.current) return;
          if (prepared.type === "Refused")
            throw new Error(cloudRefusals[prepared.refusal]);
          const { answer } = await ask({
            type: "AcceptCloudGame",
            ticket: prepared.ticket,
          });
          if (answer.type === "Refused")
            throw new Error(cloudRefusals[answer.refusal]);
          change({ ...answer, type: "openTab" });
        }, "Cannot open the game."),
    );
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
  const openPgn = (text: string) =>
    askToOpen(
      () =>
        void replace(async () => {
          const { opened } = await ask({ type: "OpenPgnText", text });
          if (!opened) throw new Error("This text holds no game.");
          change({ type: "openTab", ...opened });
          if (opened.problem) setWarning(opened.problem);
          toBoard();
        }, "Cannot open the game."),
    );
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  const copyPgn = async (game: number) => {
    setProblem(undefined);
    const contents = pgnOf(game).then(
      (pgn) => new Blob([pgn], { type: "text/plain" }),
    );
    // Safari allows the copy only while it handles the tap, so it starts before the PGN is there.
    const write = async () =>
      navigator.clipboard.write([
        new ClipboardItem({ "text/plain": contents }),
      ]);
    // A denied write may never read the contents. Observe both failures.
    const [pgn, clipboard] = await Promise.allSettled([contents, write()]);
    if (pgn.status === "rejected")
      setProblem(
        `This game cannot be written as PGN. ${errorText(pgn.reason)}`,
      );
    else if (clipboard.status === "rejected")
      setProblem("Could not copy PGN to the clipboard.");
    else setCopied(true);
  };
  /** The file gets a new state, so its game leaves the board and comes back with that one. */
  const restore = ({ game, picture }: Tab, path: string, state: number) =>
    setAsked({
      question: `Restore State ${state}? The current contents will be kept as an earlier state.${
        wouldLose(picture, identity) ? " Your unsaved changes are deleted." : ""
      }`,
      answer: "Restore",
      run: async () => {
        setProblem(undefined);
        setWarning(undefined);
        const wentOn = watchGame(game);
        let restored = false;
        try {
          const { stamp } = await ask({
            type: "PreparePgnRestore",
            path,
            number: state,
          });
          await ask({ type: "RestorePgnState", path, number: state, stamp });
          restored = true;
          if (left.current) return;
          if (wentOn()) {
            setWarning(
              `State ${state} is restored. The game on the board keeps what you have entered since.`,
            );
            return;
          }
          change({ type: "closeTab", game });
          await ask({ type: "CloseGame", game });
          const { answer } = await ask({ type: "OpenGame", path, number: 1 });
          if (answer.type === "Refusal")
            throw new Error(answer.system ?? "It is no longer there.");
          change({ ...answer, type: "openTab" });
          toBoard();
        } catch (error) {
          if (restored)
            setWarning(
              `State ${state} is restored, but the game cannot be opened. ${errorText(error)}`,
            );
          else setProblem(`Cannot restore State ${state}. ${errorText(error)}`);
          if (newest.current.shownTab === undefined) await openTab(change);
        }
      },
    });
  const file = tab?.picture.file?.path;
  const moreActions: MenuAction[] = tab
    ? [
        {
          name: "New game",
          disabled: tab.picture.notation.length === 0 && !file,
          run: startAgain,
        },
        {
          name: "Copy PGN",
          disabled: false,
          run: () => void copyPgn(tab.game),
        },
        {
          name: "Paste PGN…",
          disabled: false,
          run: () => openPage("Paste PGN"),
        },
        ...(answered("RestorePgnState")
          ? [
              {
                name: "Earlier states…",
                disabled: !file,
                run: () => file && openPage({ statesOf: file }),
              },
            ]
          : []),
      ]
    : [];
  const shownPage = pages.at(-1);
  return (
    <>
      <main
        className={inBrowser ? `${phone} ${sideways}` : phone}
        inert={shownPage !== undefined}
      >
        {tab && (
          <PhoneBoard
            key={tab.game}
            tab={tab}
            identity={identity}
            databases={databases}
            openGame={openGame}
            cloud={
              inBrowser && answered("SearchCloudPosition") ? cloud : undefined
            }
            openCloudGame={openCloudGame}
            change={change}
            focused={!asked && !shownPage}
            startAgain={startAgain}
            moreActions={inBrowser ? moreActions : undefined}
            openDatabases={
              answered("ListDatabaseGames")
                ? () => openPage("Databases")
                : undefined
            }
            openFiles={
              lists || shown.tabs.length > 1
                ? () => openPage("Files")
                : undefined
            }
            saveGame={
              saves
                ? (tool, fields) =>
                    save(
                      tab.game,
                      tool,
                      saveTarget?.(),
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
          saved={lists}
          back={back}
          show={showGame}
          open={openFile}
        />
      )}
      {shownPage === "Paste PGN" && <PastePgn back={back} open={openPgn} />}
      {tab && typeof shownPage === "object" && "statesOf" in shownPage && (
        <EarlierStates
          path={shownPage.statesOf}
          back={back}
          restore={(state) => restore(tab, shownPage.statesOf, state)}
        />
      )}
      {typeof shownPage === "object" && "path" in shownPage && (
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
      {warning && (
        <p className={message} role="alert">
          {warning}{" "}
          <button
            type="button"
            className="actionButton"
            onClick={() => setWarning(undefined)}
          >
            Close
          </button>
        </p>
      )}
      {copied && !problem && <output className={message}>Copied PGN</output>}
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

/** What the bar has no room for on a small phone. */
function MoreMenu({ entries }: { entries: readonly MenuAction[] }) {
  const [open, setOpen] = useState(false);
  const group = useRef<HTMLDivElement>(null);
  return (
    <div className={more} ref={group}>
      <button
        type="button"
        className={iconButton}
        aria-label="More"
        title="More"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Ellipsis />
      </button>
      {open && (
        <Menu
          name="More"
          entries={entries}
          placement={{ titles: group }}
          onClose={(reason) => {
            if (reason === "dismiss")
              group.current?.querySelector("button")?.focus();
            setOpen(false);
          }}
        />
      )}
    </div>
  );
}

function PhoneBoard({
  tab,
  identity,
  databases: { databases, load, searched, search },
  openGame,
  cloud,
  openCloudGame,
  change,
  focused,
  startAgain,
  moreActions,
  openDatabases,
  openFiles,
  saveGame,
}: {
  tab: Tab;
  identity: object;
  databases: ReturnType<typeof useDatabases>;
  openGame: (target: DatabaseGameTarget) => void;
  /** Without it the phone shows no way to the Cloud. */
  cloud: ReturnType<typeof useCloud> | undefined;
  openCloudGame: (target: CloudGameTarget) => void;
  change: (change: Change) => void;
  focused: boolean;
  startAgain: () => void;
  /** They stand in a menu, with the new game among them. */
  moreActions: readonly MenuAction[] | undefined;
  /** Without them the phone shows no way to these pages. */
  openDatabases: (() => void) | undefined;
  openFiles: (() => void) | undefined;
  saveGame:
    | ((
        tool: SaveTool,
        fields?: Partial<Record<EditableTag, string>>,
      ) => Promise<boolean>)
    | undefined;
}) {
  const { picture } = tab;
  const answered = use(Answered);
  const choices = belowBoard.filter(
    (name) =>
      name === "Notation" ||
      (name === "Cloud" ? cloud : answered("SearchDatabasePosition")),
  );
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
        {moreActions ? (
          <MoreMenu entries={moreActions} />
        ) : (
          <IconButton
            name="New game"
            icon={Plus}
            disabled={picture.notation.length === 0}
            onClick={startAgain}
          />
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
          target={picture.file?.path ?? saveTarget?.()}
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
            bottomSide={bottomSide}
            onFlip={turn.run}
            onMove={(move) => game.edit({ type: "PlayMove", ...move })}
            onShapes={(shapes) => game.edit({ type: "SetShapes", ...shapes })}
          />
        </GameBoard>
      </section>
      <ShowOnBoard value={setPreview}>
        {/* Hidden, a running analysis goes on. A search needs the room on a small screen. */}
        {EngineFace && (
          <div className={engine} hidden={below !== "Notation"}>
            <StartFaceTasks value={false}>
              <EngineFace game={game} app={app} focused={false} />
            </StartFaceTasks>
          </div>
        )}
      </ShowOnBoard>
      {choices.length > 1 && (
        <fieldset className={choice} aria-label="Below the board">
          {choices.map((name) => (
            <button
              key={name}
              type="button"
              aria-pressed={below === name}
              onClick={() => {
                setBelow(name);
                if (name === "Position search") void load();
                if (name === "Cloud" && cloud?.connection?.type !== "Connected")
                  void cloud?.connect();
              }}
            >
              {name}
            </button>
          ))}
        </fieldset>
      )}
      <section className={notation} aria-label={below}>
        {below === "Notation" && NotationFace && (
          <NotationFace
            game={game}
            app={app}
            focused={focused}
            newGameActions={
              moreActions && (
                <p className={hint}>
                  Play a move or paste a PGN from the menu More.
                </p>
              )
            }
          />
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
        {below === "Cloud" && cloud && (
          <CloudSearch game={game} cloud={cloud} open={openCloudGame} />
        )}
      </section>
    </BoardIdentity>
  );
}
