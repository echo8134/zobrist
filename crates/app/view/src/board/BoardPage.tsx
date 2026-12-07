import { ArrowUpDown } from "lucide-react";
import { useEffect, useLayoutEffect } from "react";
import { AnnotationPanel } from "../AnnotationPanel";
import type { App } from "../component";
import { IconButton } from "../controls/IconButton";
import { Notation } from "../Notation";
import { Tablebase } from "../Tablebase";
import { Board } from "./Board";
import styles from "./BoardPage.module.css";
import { GameDataForm } from "./GameDataForm";
import { NotationTools } from "./NotationTools";
import { PositionPanel, PositionTools } from "./PositionTools";
import { editSetup, type SetupEdit } from "./positionSetup";
import {
  type Change,
  gameOf,
  isSaveKey,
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
  boardPart,
  boardStage,
  boardColumn,
  buttonRow,
  notationArea,
  refusedSave,
  recordedValues,
  notationScroller,
} = styles;

/** What the board page needs from the frame. */
export type Boards = {
  change: (change: Change) => void;
  /** The tab as it is now, also before React drew it. */
  now: (game: number) => Tab | undefined;
  /** The PGN file that takes a game without a file. */
  saveTarget: () => string | undefined;
  tell: App["tell"];
};

export function BoardPage({ tab, boards }: { tab: Tab; boards: Boards }) {
  const { change, now } = boards;
  const { panel, picture } = tab;
  const game = gameOf(tab, change);
  const saveGame = async (tool: SaveTool) => {
    if (await save(tab.game, tool, boards.saveTarget(), now, change)) {
      const path = now(tab.game)?.picture.file?.path;
      if (path !== undefined) boards.tell("gamesWritten", { path });
    }
  };
  const onEditSetup = (edit: SetupEdit) =>
    editSetup(tab.game, edit, now, change);
  const setGameData = (gameData: Tab["gameData"]) =>
    change({ type: "setGameData", game: tab.game, gameData });
  const saveMessage = tab.refusedSave
    ? refusedSaveLine(tab.refusedSave)
    : tab.saveWarning;
  // A layout effect, so that a key right after a new picture is drawn starts from that picture.
  // A plain effect runs later, and until then the key would start from the picture before.
  useLayoutEffect(() => {
    if (panel !== undefined) return;
    const act = (event: KeyboardEvent) => {
      // The key of Save works in a field too. The field sends its text first.
      if (isSaveKey(event)) {
        event.preventDefault();
        saveGame("Save");
        return;
      }
      const { target } = event;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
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
  }, [panel, picture, game, saveGame]);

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
    <main className={area}>
      <div className={boardPart}>
        <div className={boardStage}>
          <div className={boardColumn}>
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
            <div className={buttonRow}>
              <IconButton
                name="Turn the board"
                icon={ArrowUpDown}
                onClick={() => change({ type: "turnBoard", game: tab.game })}
              />
              <PositionTools tab={tab} change={change} />
            </div>
          </div>
        </div>
        {panel === undefined && (
          <Tablebase key={picture.revision} game={tab.game} picture={picture} />
        )}
      </div>
      <PositionPanel
        onEditSetup={onEditSetup}
        draw={game.draw}
        tab={tab}
        change={change}
        className={notationArea}
        annotations={
          <AnnotationPanel
            picture={picture}
            onAnnotate={(annotation) => game.edit(annotation)}
          />
        }
      >
        <NotationTools
          picture={picture}
          onUse={(tool) => game.edit({ type: tool })}
          onSave={saveGame}
          gameDataOpen={tab.gameData !== "closed"}
          onToggleGameData={() =>
            setGameData(tab.gameData === "closed" ? "open" : "closed")
          }
        />
        {saveMessage && (
          <p className={refusedSave} role="alert">
            {saveMessage}
          </p>
        )}
        <GameDataForm
          mode={tab.gameData}
          picture={picture}
          onSetTag={(tag, text) => setTag(game, tag, text)}
          onSetResult={(result) => game.edit({ type: "SetResult", result })}
          onSave={() => saveGame("ConfirmSave")}
          onCancel={() => setGameData("closed")}
        />
        {(picture.evaluation !== undefined || picture.clock !== undefined) && (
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
        <div className={notationScroller}>
          <Notation
            mainLine={picture.notation}
            startComments={picture.startComments}
            currentPlace={picture.place}
            onGoTo={(place) => game.edit({ type: "GoTo", place })}
          />
        </div>
      </PositionPanel>
    </main>
  );
}
