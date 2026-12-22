import {
  ArrowLeft,
  ArrowUpDown,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  GitFork,
  type LucideIcon,
} from "lucide-react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type AnalysisControl,
  type App,
  acceptsBoardShortcut,
  type Component,
  type DatabaseControls,
  isSaveKey,
  PublishAnalysis,
} from "../component";
import { opensGameInBackground } from "../controls/GameRows";
import { IconButton } from "../controls/IconButton";
import { Menu, type MenuEntries } from "../controls/Menu";
import type { EditableTag } from "../generated/EditableTag";
import type { MoveSquares } from "../generated/MoveSquares";
import { Board } from "./Board";
import { BoardMenus, useBoardMenus } from "./BoardMenus";
import styles from "./BoardPage.module.css";
import { BoardAppearanceDialog } from "./BoardSettings";
import { federationFlags } from "./federationFlags";
import { GameDataForm } from "./GameDataForm";
import { MiniSelection } from "./MiniSelection";
import { NotationTools } from "./NotationTools";
import { PositionPanel } from "./PositionPanel";
import { editSetup, type SetupEdit } from "./positionSetup";
import {
  browseGames,
  type Change,
  continuations,
  gameOf,
  type Move,
  placeToAskFor,
  type RecentGame,
  refusedSaveLine,
  type SaveTool,
  type Shapes,
  save,
  setTag,
  type Tab,
  toolForKey,
} from "./tabs";

const {
  area,
  tiled,
  boardPart,
  tileBoard,
  boardColumn,
  withPlayers,
  playerRow,
  playerLabel,
  playerDetails,
  playerHeading,
  playerTitle,
  playerName,
  playerOrigin,
  rating,
  stone,
  toMove,
  playerTimes,
  remaining,
  spent,
  navigation,
  choices,
  gameNavigation: gameNavigationClass,
  notationArea,
  setupArea,
  refusedSave,
  openingProblem,
} = styles;

const navigationKeys = [
  { key: "Home", name: "Starting position", icon: ChevronsLeft },
  { key: "ArrowLeft", name: "Previous move", icon: ChevronLeft },
  { key: "ArrowRight", name: "Next move", icon: ChevronRight },
  { key: "End", name: "End of line", icon: ChevronsRight },
] as const;

function ContinuationPicker({
  moves,
  focused,
  onChoose,
}: {
  moves: ReturnType<typeof continuations>;
  focused: boolean;
  onChoose: (place: number[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const picker = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!focused) return;
    if (open) {
      picker.current
        ?.querySelector<HTMLButtonElement>('[role="menuitem"]')
        ?.focus();
      return;
    }
    const show = (event: KeyboardEvent) => {
      if (
        event.key !== "ArrowDown" ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        !acceptsBoardShortcut(event) ||
        !picker.current?.getClientRects().length
      )
        return;
      event.preventDefault();
      setOpen(true);
    };
    document.addEventListener("keydown", show);
    return () => document.removeEventListener("keydown", show);
  }, [focused, open]);
  return (
    <div className={choices} ref={picker}>
      <button
        type="button"
        title="Choose continuation (↓)"
        aria-label="Choose continuation"
        aria-keyshortcuts="ArrowDown"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <GitFork aria-hidden="true" />
      </button>
      {open && (
        <Menu
          name="Continuations"
          placement={{ titles: picker }}
          entries={moves.map((move) => {
            const matches = moves.filter((other) => other.text === move.text);
            const suffix =
              matches.length > 1 ? ` (${matches.indexOf(move) + 1})` : "";
            return {
              name: `${move.number}${move.side === "white" ? "." : "..."} ${move.text}${suffix}`,
              disabled: false,
              run: () => onChoose(move.place),
            };
          })}
          onClose={(reason) => {
            if (reason === "dismiss")
              picker.current?.querySelector("button")?.focus();
            setOpen(false);
          }}
        />
      )}
    </div>
  );
}

/** What the board page needs from the frame. */
export type Boards = {
  change: (change: Change) => void;
  /** The tab as it is now, also before React drew it. */
  now: (game: number) => Tab | undefined;
  selected: () => number | undefined;
  recentGames: () => readonly RecentGame[];
  protectCopy: (game: number) => boolean;
  /** The PGN file that takes a game without a file. */
  saveTarget: () => string | undefined;
  afterSave?: (() => void) | undefined;
  /** The handle that every face beside the board gets. */
  app: App;
};

/** A face beside the board, with the name of its component. */
type Face = {
  name: string;
  beside: NonNullable<Component["beside"]>;
};
type Faces = readonly Face[];

/** What the board page puts into the tiles of a kind, by the name of the kind. */
export type TileContents = Readonly<
  Record<
    string,
    {
      content: ReactNode;
      /** The controls in the corner of the tile, beside its close control. */
      controls: readonly { name: string; icon: LucideIcon; run: () => void }[];
    }
  >
>;
/**
 * How the frame shows a board tab as tiles. The frame keeps the tiles and their layout, and
 * the board page gives a tile its content.
 */
export type Tiles = {
  comparing: boolean;
  restore: (() => void) | undefined;
  databases: DatabaseControls;
  analysis: {
    targets: { tile: object; reveal: () => void; close: () => void }[];
    add: ((manual: boolean) => void) | undefined;
  };
  /** The entries of View that switch a tile on or add one. */
  view: MenuEntries;
  /** The entries of the menu Layout. */
  layout: MenuEntries;
  /**
   * Draws the tiles. A tile of a kind without content shows its name. A hidden layer keeps
   * its tiles and their content alive and takes no room.
   */
  layer: (contents: TileContents, hidden: boolean) => ReactNode;
};

export function BoardPage({
  tab,
  boards,
  faces,
  tiles,
  side,
  focused,
  onBack,
}: {
  tab: Tab;
  boards: Boards;
  faces: Faces;
  tiles: Tiles;
  side: "left" | "right" | "top" | "bottom" | undefined;
  onBack?: (() => void) | undefined;
  focused: boolean;
}) {
  const { change, now, app } = boards;
  const { panel, picture } = tab;
  const { game, onMove, onShapes } = useMemo(() => {
    const game = gameOf({ game: tab.game, picture }, change);
    return {
      game,
      onMove: (move: Move) => game.edit({ type: "PlayMove", ...move }),
      onShapes: (shapes: Shapes) => game.edit({ type: "SetShapes", ...shapes }),
    };
  }, [tab.game, picture, change]);
  const focus = () => {
    if (boards.selected() !== tab.game)
      change({ type: "showTab", game: tab.game });
  };
  const [browsing, setBrowsing] = useState(false);
  const [browseError, setBrowseError] = useState("");
  const pendingBrowse = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => pendingBrowse.current?.abort(), []);
  const { sequence } = tab;
  const browse = async (direction: -1 | 1) => {
    if (pendingBrowse.current) return;
    const request = new AbortController();
    pendingBrowse.current = request;
    // A draft such as a comment stays in its field until blur. New input takes precedence.
    for (const event of [
      "pointerdown",
      "keydown",
      "beforeinput",
      "input",
      "drop",
    ]) {
      document.addEventListener(event, () => request.abort(), {
        capture: true,
        signal: request.signal,
      });
    }
    setBrowsing(true);
    setBrowseError("");
    try {
      await browseGames(
        tab.game,
        direction,
        now,
        boards.selected,
        change,
        request.signal,
        () => boards.protectCopy(tab.game),
      );
    } catch (reason) {
      if (!request.signal.aborted)
        setBrowseError(
          reason instanceof Error ? reason.message : String(reason),
        );
    } finally {
      request.abort();
      pendingBrowse.current = null;
      setBrowsing(false);
    }
  };
  const gameNavigation = sequence && (
    <nav
      className={gameNavigationClass}
      aria-label="Game list"
      aria-busy={browsing}
    >
      <button
        type="button"
        aria-label="Previous game"
        title="Previous game"
        disabled={browsing || sequence.position <= 1}
        onClick={() => browse(-1)}
      >
        <ChevronLeft aria-hidden="true" />
      </button>
      <span aria-live="polite" aria-atomic="true">
        Game {sequence.position.toLocaleString("en")} of{" "}
        {sequence.total.toLocaleString("en")}
      </span>
      <button
        type="button"
        aria-label="Next game"
        title="Next game"
        disabled={browsing || sequence.position >= sequence.total}
        onClick={() => browse(1)}
      >
        <ChevronRight aria-hidden="true" />
      </button>
    </nav>
  );
  const saveGame = async (
    tool: SaveTool,
    destination?: string,
    fields?: Partial<Record<EditableTag, string>>,
    picked = false,
  ) => {
    if (await save(tab.game, tool, destination, now, change, fields)) {
      if (tool === "ConfirmDatabase" && destination) {
        app.tell("databaseWritten", { path: destination });
        boards.afterSave?.();
        return;
      }
      const path = now(tab.game)?.picture.file?.path;
      if (path !== undefined)
        app.tell("gamesWritten", {
          path,
          ...(picked && destination && { picked: destination }),
        });
      if (tool === "ConfirmSave") boards.afterSave?.();
    }
  };
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const tools = useBoardMenus(
    tab,
    change,
    (tool) => game.edit({ type: tool }),
    saveGame,
    () => setAppearanceOpen(true),
    tiles,
  );
  const [controls, setControls] = useState(new Map<object, AnalysisControl>());
  const publish = useCallback(
    (tile: object, control: AnalysisControl | undefined) => {
      setControls((previous) => {
        const next = new Map(previous);
        if (control) next.set(tile, control);
        else next.delete(tile);
        return next;
      });
    },
    [],
  );
  const databases = faces.find(({ beside }) => beside.databaseTools)?.beside;
  const DatabaseTools = databases?.databaseTools;
  const RepertoireHints = databases?.repertoireHints;
  const [repertoireMoves, setRepertoireMoves] = useState<MoveSquares[]>([]);
  const engine = faces.find(({ beside }) => beside.analysisTools);
  const AnalysisTools = engine?.beside.analysisTools;
  const { targets, add } = tiles.analysis;
  const current = targets.find(({ tile }) => controls.get(tile)?.current);
  const idle = targets.find(({ tile }) => !controls.get(tile)?.running);
  const toggle =
    current?.close ??
    (idle
      ? () => {
          const start = controls.get(idle.tile)?.start;
          if (!start) return idle.close();
          idle.reveal();
          start();
        }
      : add && (() => add(false)));
  const onEditSetup = (edit: SetupEdit) =>
    editSetup(tab.game, edit, now, change);
  const setGameData = (gameData: Tab["gameData"]) =>
    change({ type: "setGameData", game: tab.game, gameData });
  const message = tab.refusedSave
    ? refusedSaveLine(tab.refusedSave)
    : tab.saveWarning;
  const saveMessage = message && (
    <p className={refusedSave} role="alert">
      {message}
    </p>
  );
  const copyMessage = tools.copyError && (
    <p className={refusedSave} role="alert">
      {tools.copyError}
    </p>
  );
  const openingMessage = (browseError || tab.openingProblem) && (
    <p className={openingProblem} role="alert">
      {browseError || tab.openingProblem}
    </p>
  );
  function player(side: Tab["bottomSide"]) {
    const color = side === "white" ? "White" : "Black";
    const recorded = (tagName: string) => {
      const value = picture.tags
        .find((tag) => tag.name === tagName)
        ?.value.trim();
      return value && value !== "?" && value !== "-" ? value : undefined;
    };
    const name = recorded(color);
    const title = recorded(`${color}Title`);
    const federation = recorded(`${color}Fed`);
    const elo = recorded(`${color}Elo`);
    const flag =
      federation &&
      !navigator.platform?.startsWith("Win") &&
      Object.hasOwn(federationFlags, federation)
        ? federationFlags[federation]
        : undefined;
    const clock = [picture.clock, picture.previousClock].find(
      (reading) => reading?.side === side,
    );
    const elapsed = [picture.elapsed, picture.previousElapsed].find(
      (reading) => reading?.side === side,
    );
    return (
      <>
        <div className={playerLabel}>
          <span
            className={stone}
            data-side={side}
            role="img"
            aria-label={`${color} player`}
          />
          <div className={playerDetails}>
            <div className={playerHeading}>
              {title && <span className={playerTitle}>{title}</span>}
              <span className={playerName} title={name}>
                {name ?? color}
              </span>
              {picture.turn === side && (
                <span
                  className={toMove}
                  role="img"
                  title={`${color} to move`}
                  aria-label={`${color} to move`}
                />
              )}
            </div>
            {(federation || elo) && (
              <div className={playerOrigin}>
                {flag ? (
                  <span role="img" title={federation} aria-label={federation}>
                    {flag}
                  </span>
                ) : (
                  federation && <span>{federation}</span>
                )}
                {elo && <span className={rating}>{elo}</span>}
              </div>
            )}
          </div>
        </div>
        {(clock || elapsed) && (
          <div className={playerTimes}>
            {clock && (
              <span
                className={remaining}
                role="img"
                aria-label={`${color} clock ${clock.time}`}
              >
                {clock.time}
              </span>
            )}
            {elapsed && (
              <span
                className={spent}
                role="img"
                aria-label={`${color} spent ${elapsed.time}`}
              >
                {`spent ${elapsed.time}`}
              </span>
            )}
          </div>
        )}
      </>
    );
  }
  const squares = (
    <Board
      key={panel?.type === "setup" ? "setup" : "game"}
      focused={focused}
      inert={
        panel?.type === "paste" ? !!panel.combined : panel?.status === "pending"
      }
      setup={
        panel?.type === "setup"
          ? {
              draft: panel.draft,
              onPieces: (pieces) =>
                onEditSetup({ type: "Fields", fields: { pieces } }),
            }
          : undefined
      }
      picture={picture}
      bottomSide={tab.bottomSide}
      onFlip={tools.turn.run}
      onAppearance={() => setAppearanceOpen(true)}
      onMove={onMove}
      onShapes={onShapes}
      repertoire={tab.repertoireHints && !panel ? repertoireMoves : undefined}
    />
  );
  const replies = picture.hasNextMove ? continuations(picture) : [];
  const board = panel ? (
    squares
  ) : (
    <>
      <div className={playerRow}>
        {player(tab.bottomSide === "white" ? "black" : "white")}
      </div>
      {squares}
      <div
        className={playerRow}
        data-has-moves={picture.place.length > 0 || picture.hasNextMove}
      >
        {player(tab.bottomSide)}
        <nav className={navigation} aria-label="Move navigation">
          {replies.length > 1 && (
            <ContinuationPicker
              key={`${picture.revision}:${picture.place.join()}`}
              moves={replies}
              focused={focused}
              onChoose={(place) => game.edit({ type: "GoTo", place })}
            />
          )}
          <IconButton
            name={tools.turn.name}
            icon={ArrowUpDown}
            onClick={tools.turn.run}
          />
          {navigationKeys.map(({ key, name, icon }) => (
            <IconButton
              key={key}
              name={name}
              icon={icon}
              disabled={
                key === "Home" || key === "ArrowLeft"
                  ? picture.place.length === 0
                  : !picture.hasNextMove
              }
              onClick={() => {
                const place = placeToAskFor(key, picture);
                if (place) void game.edit({ type: "GoTo", place });
              }}
            />
          ))}
        </nav>
      </div>
    </>
  );
  // Setup and paste temporarily cover the tiles. Keep running tasks mounted underneath.
  const tileContents: TileContents = Object.fromEntries([
    [
      "Board",
      {
        content: panel === undefined && (
          <div className={tileBoard}>
            <div className={`${boardColumn} ${withPlayers}`}>{board}</div>
          </div>
        ),
        controls: [],
      },
    ],
    ...faces.map(({ name, beside }) => [
      beside.tile.name,
      {
        content: (beside.keepAlive || panel === undefined) && (
          <>
            {name === "Notation" && (
              <NotationTools
                groups={tools.notation}
                compact={tiles.comparing}
              />
            )}
            <beside.view
              newGameActions={
                name === "Notation" &&
                tab.fresh && (
                  <MiniSelection
                    tab={tab}
                    boards={boards}
                    setup={tools.setup}
                  />
                )
              }
              game={game}
              app={app}
              focused={focused && !panel && !appearanceOpen}
            />
          </>
        ),
        controls: [],
      },
    ]),
  ]);
  // A layout effect, so that a key right after a new picture is drawn starts from that picture.
  // A plain effect runs later, and until then the key would start from the picture before.
  useLayoutEffect(() => {
    if (panel !== undefined || appearanceOpen) return;
    const act = (event: KeyboardEvent) => {
      if (boards.selected() !== tab.game || event.defaultPrevented) return;
      const { target } = event;
      if (tab.gameData !== "closed") return;
      if (isSaveKey(event)) {
        event.preventDefault();
        saveGame("Save");
        return;
      }
      if (
        event.key === "F2" &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.shiftKey &&
        !event.isComposing &&
        !document.querySelector('dialog[open], [role="menu"], :popover-open') &&
        !(
          target instanceof HTMLElement &&
          (target.isContentEditable ||
            target.closest("input, textarea, select"))
        )
      ) {
        event.preventDefault();
        change({ type: "setGameData", game: tab.game, gameData: "open" });
        return;
      }
      if (
        event.key === "Escape" &&
        tiles.restore &&
        !document.querySelector("dialog[open], [role=menu]")
      ) {
        event.preventDefault();
        tiles.restore();
        return;
      }
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        (target instanceof HTMLElement && target.isContentEditable)
      ) {
        return;
      }
      const tool = toolForKey(event);
      const place = placeToAskFor(event.key, picture);
      if (tool !== undefined) {
        event.preventDefault();
        game.edit({ type: tool });
      } else if (place !== undefined) {
        event.preventDefault();
        game.edit({ type: "GoTo", place });
      }
    };
    document.addEventListener("keydown", act);
    return () => document.removeEventListener("keydown", act);
  }, [
    appearanceOpen,
    boards,
    change,
    panel,
    picture,
    game,
    saveGame,
    tab.gameData,
    tab.game,
    tiles.restore,
  ]);

  // The board keeps focus on a mouse press. A button can also receive a click without a
  // mouse press. In both cases the field must send its text before the action.
  useEffect(() => {
    if (!focused) return;
    const leaveField = (event: MouseEvent) => {
      if (opensGameInBackground(event)) return;
      const focused = document.activeElement;
      if (
        (focused instanceof HTMLInputElement ||
          focused instanceof HTMLTextAreaElement ||
          focused instanceof HTMLSelectElement) &&
        focused !== event.target
      ) {
        focused.blur();
      }
    };
    document.addEventListener("mousedown", leaveField, true);
    document.addEventListener("click", leaveField, true);
    return () => {
      document.removeEventListener("mousedown", leaveField, true);
      document.removeEventListener("click", leaveField, true);
    };
  }, [focused]);

  return (
    <PublishAnalysis value={publish}>
      <main
        className={panel ? area : tiled}
        data-game={tab.game}
        tabIndex={-1}
        aria-label={side && `${side[0]?.toUpperCase()}${side.slice(1)} pane`}
        data-pane={side}
        data-focused={side && focused ? "true" : undefined}
        onPointerDownCapture={focus}
        onFocusCapture={focus}
        onClickCapture={focus}
      >
        <BoardMenus
          menus={tools.menus}
          copied={tools.copied}
          navigation={
            panel === undefined && (
              <>
                {onBack && (
                  <IconButton
                    name="Back to list"
                    icon={ArrowLeft}
                    onClick={onBack}
                  />
                )}
                {gameNavigation}
              </>
            )
          }
          engine={
            panel === undefined &&
            AnalysisTools && (
              <AnalysisTools
                running={Boolean(current)}
                toggle={toggle}
                add={add && (() => add(true))}
              />
            )
          }
          databases={
            panel === undefined &&
            DatabaseTools && (
              <>
                <DatabaseTools {...tiles.databases} />
                <IconButton
                  name="Repertoire hints"
                  icon={BookOpen}
                  pressed={!!tab.repertoireHints}
                  onClick={() =>
                    change({ type: "toggleRepertoireHints", game: tab.game })
                  }
                />
                {tab.repertoireHints && RepertoireHints && (
                  <RepertoireHints game={game} onMoves={setRepertoireMoves} />
                )}
              </>
            )
          }
        />
        {!panel && (
          <>
            {copyMessage}
            {tab.gameData === "closed" && saveMessage}
            {openingMessage}
          </>
        )}
        {tiles.layer(tileContents, panel !== undefined)}
        {panel && (
          <>
            <div className={boardPart}>
              <div className={boardColumn}>
                {board}
                <IconButton
                  name={tools.turn.name}
                  icon={ArrowUpDown}
                  onClick={tools.turn.run}
                />
              </div>
            </div>
            <aside
              className={
                panel?.type === "setup"
                  ? `${notationArea} ${setupArea}`
                  : notationArea
              }
              inert={panel?.status === "pending"}
            >
              <PositionPanel
                tab={tab}
                change={change}
                now={now}
                onEditSetup={onEditSetup}
              />
            </aside>
          </>
        )}
        {appearanceOpen && (
          <BoardAppearanceDialog onClose={() => setAppearanceOpen(false)} />
        )}
        {tab.gameData !== "closed" && (
          <GameDataForm
            mode={tab.gameData}
            picture={picture}
            onSetTag={(tag, text) => setTag(game, tag, text)}
            onSetResult={(result) => game.edit({ type: "SetResult", result })}
            source={picture.file?.path ?? picture.database ?? tab.fromDocument}
            target={picture.file?.path ?? boards.saveTarget()}
            onSave={(target, fields, choice) =>
              saveGame(
                tab.gameData !== "openToSave"
                  ? "Save"
                  : choice === "database"
                    ? "ConfirmDatabase"
                    : "ConfirmSave",
                target,
                fields,
                choice === "pgn",
              )
            }
            onClose={() => setGameData("closed")}
          >
            {saveMessage}
          </GameDataForm>
        )}
      </main>
    </PublishAnalysis>
  );
}
