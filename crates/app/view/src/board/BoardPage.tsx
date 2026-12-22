import { ArrowUpDown, type LucideIcon } from "lucide-react";
import { type ReactNode, useEffect, useLayoutEffect } from "react";
import { type App, type Component, isSaveKey } from "../component";
import { IconButton } from "../controls/IconButton";
import type { MenuEntries } from "../controls/Menu";
import { Board } from "./Board";
import { BoardMenus, useBoardMenus } from "./BoardMenus";
import styles from "./BoardPage.module.css";
import { GameDataForm } from "./GameDataForm";
import { NotationTools } from "./NotationTools";
import { PositionPanel } from "./PositionPanel";
import { editSetup, type SetupEdit } from "./positionSetup";
import {
  type Change,
  gameOf,
  placeToAskFor,
  refusedSaveLine,
  type SaveTool,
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
  notationArea,
  setupArea,
  refusedSave,
  openingProblem,
  keptFace,
} = styles;

/** What the board page needs from the frame. */
export type Boards = {
  change: (change: Change) => void;
  /** The tab as it is now, also before React drew it. */
  now: (game: number) => Tab | undefined;
  /** The PGN file that takes a game without a file. */
  saveTarget: () => string | undefined;
  /** The handle that every face beside the board gets. */
  app: App;
};

/** A face beside the board, with the name of its component. */
type Face = {
  name: string;
  beside: NonNullable<Component["beside"]>;
  pane: { checked: boolean; toggle: () => void } | undefined;
};
/** The faces in column order. The frame decides their order. */
export type Faces = readonly Face[];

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
  /** Whether board tabs show tiles. */
  shown: boolean;
  toggle: () => void;
  /** The entries of View that switch a tile on or add one. */
  view: MenuEntries;
  /** The entries of the menu Layout. */
  layout: MenuEntries;
  /** The layout and the number of tiles, as the menu row says them. */
  status: string;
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
}: {
  tab: Tab;
  boards: Boards;
  faces: Faces;
  tiles: Tiles;
}) {
  const { change, now, app } = boards;
  const { panel, picture } = tab;
  const game = gameOf(tab, change);
  const saveGame = async (tool: SaveTool) => {
    if (await save(tab.game, tool, boards.saveTarget(), now, change)) {
      const path = now(tab.game)?.picture.file?.path;
      if (path !== undefined) app.tell("gamesWritten", { path });
    }
  };
  const tools = useBoardMenus(
    tab,
    change,
    (tool) => game.edit({ type: tool }),
    saveGame,
    faces,
    tiles,
  );
  const face = ({ name, beside }: Face) =>
    beside.keepAlive ? (
      <div key={name} className={keptFace} hidden={panel !== undefined}>
        <beside.view game={game} app={app} />
      </div>
    ) : (
      panel === undefined && <beside.view key={name} game={game} app={app} />
    );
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
  const exportMessage = tools.exportError && (
    <p className={refusedSave} role="alert">
      This game cannot be written as PGN. {tools.exportError}
    </p>
  );
  const openingMessage = tab.openingProblem && (
    <p className={openingProblem} role="alert">
      {tab.openingProblem}
    </p>
  );
  const board = (
    <Board
      key={panel?.type === "setup" ? "setup" : "game"}
      inert={panel?.type !== "paste" && panel?.status === "pending"}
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
      onMove={(move) => game.edit({ type: "PlayMove", ...move })}
      onShapes={(shapes) => game.edit({ type: "SetShapes", ...shapes })}
    />
  );
  // In a mode the board stands beside the panel of the mode, and the layer of the tiles is
  // hidden. Only a face that keeps a running task stays in its tile, as it stays in the column.
  const tileContents: TileContents = Object.fromEntries([
    [
      "Board",
      {
        content: panel === undefined && (
          <div className={tileBoard}>
            <div className={boardColumn}>{board}</div>
          </div>
        ),
        controls: [{ ...tools.turn, icon: ArrowUpDown }],
      },
    ],
    ...faces.map(({ name, beside }) => [
      beside.tile.name,
      {
        content: (beside.keepAlive || panel === undefined) && (
          <>
            {name === "Notation" && <NotationTools groups={tools.notation} />}
            <beside.view game={game} app={app} />
          </>
        ),
        controls: [],
      },
    ]),
  ]);
  // A layout effect, so that a key right after a new picture is drawn starts from that picture.
  // A plain effect runs later, and until then the key would start from the picture before.
  useLayoutEffect(() => {
    if (panel !== undefined) return;
    const act = (event: KeyboardEvent) => {
      const { target } = event;
      const confirmFromDialog =
        tab.gameData === "openToSave" &&
        event.key === "Enter" &&
        (target === document.body || target instanceof HTMLDialogElement);
      // The key of Save works in a field too. The field sends its text first.
      if (isSaveKey(event) || confirmFromDialog) {
        event.preventDefault();
        saveGame(tab.gameData === "openToSave" ? "ConfirmSave" : "Save");
        return;
      }
      if (tab.gameData !== "closed") return;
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
  }, [panel, picture, game, saveGame, tab.gameData]);

  // The board keeps focus on a mouse press. A button can also receive a click without a
  // mouse press. In both cases the field must send its text before the action.
  useEffect(() => {
    const leaveField = ({ target }: MouseEvent) => {
      const focused = document.activeElement;
      if (
        (focused instanceof HTMLInputElement ||
          focused instanceof HTMLTextAreaElement ||
          focused instanceof HTMLSelectElement) &&
        focused !== target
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
  }, []);

  return (
    <main className={tools.asTiles ? tiled : area}>
      <BoardMenus
        menus={tools.menus}
        copied={tools.copied}
        layout={tools.asTiles ? tiles.status : undefined}
      />
      {tools.asTiles && (
        <>
          {exportMessage}
          {tab.gameData === "closed" && saveMessage}
          {openingMessage}
        </>
      )}
      {tiles.shown && tiles.layer(tileContents, panel !== undefined)}
      {!tools.asTiles && (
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
            {panel === undefined ? (
              <>
                <NotationTools groups={tools.notation} />
                {exportMessage}
                {tab.gameData === "closed" && saveMessage}
              </>
            ) : (
              <PositionPanel
                tab={tab}
                change={change}
                onEditSetup={onEditSetup}
              />
            )}
            {!tiles.shown &&
              faces.filter(({ pane }) => pane?.checked !== false).map(face)}
            {panel === undefined && openingMessage}
          </aside>
        </>
      )}
      {tab.gameData !== "closed" && (
        <GameDataForm
          mode={tab.gameData}
          picture={picture}
          onSetTag={(tag, text) => setTag(game, tag, text)}
          onSetResult={(result) => game.edit({ type: "SetResult", result })}
          onSave={() => saveGame("ConfirmSave")}
          onClose={() => setGameData("closed")}
        >
          {saveMessage}
        </GameDataForm>
      )}
    </main>
  );
}
