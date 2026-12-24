import {
  type ReactNode,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  BoardIdentity,
  FaceIdentity,
  type GameEdit,
  isSaveKey,
} from "../component";
import { AnnotationPanel } from "../controls/AnnotationPanel";
import { variationTools } from "../controls/moveTools";
import { NotationFace } from "../controls/Notation";
import type { GamePicture } from "../generated/GamePicture";
import type { Side } from "../generated/Side";
import styles from "./AnalysisWorkspace.module.css";
import { Board } from "./Board";
import { takesKeys, useLeaveField } from "./fields";
import { GameBoard } from "./GameBoard";
import { placeAfterStep } from "./moveNavigation";
import { NotationTools } from "./NotationTools";
import type { Move, Shapes } from "./tabs";

const { workspace, tiles, tile, boardTile } = styles;

/**
 * The board, the notation and the comment of one game outside the desktop frame. The host keeps
 * the picture and gives each game a workspace with a key of its own.
 */
export function AnalysisWorkspace({
  picture,
  edit,
  focused,
  onSave,
  panel,
  engine,
}: {
  picture: GamePicture;
  /** Keep the comment and the optional panel mounted when switching between them. */
  panel?: { shown: boolean; content: ReactNode } | undefined;
  /** Stands under the notation while the player wants an engine. */
  engine?: ReactNode;
  /** Resolves to the picture of the answer, or to null when the edit was refused. */
  edit: (intent: GameEdit) => Promise<GamePicture | null>;
  focused: boolean;
  /** Runs right after the comment field sent its text, so the host first waits for its edits. */
  onSave: () => void;
}) {
  const [identity] = useState(() => ({}));
  const [bottomSide, setBottomSide] = useState<Side>("white");
  const turnBoard = () =>
    setBottomSide((side) => (side === "white" ? "black" : "white"));
  // A host may pass a new function with each render, and that must not reach into a drag.
  const latestEdit = useRef(edit);
  useLayoutEffect(() => {
    latestEdit.current = edit;
  }, [edit]);
  const send = useCallback(
    (intent: GameEdit) => latestEdit.current(intent),
    [],
  );
  const [restored, setRestored] = useState({ from: picture, picture });
  const { game, onMove, onShapes } = useMemo(() => {
    // The board shows a move or a drawing before the answer. After a refusal it gets a new
    // copy of the picture, because it draws only a picture that it does not have yet.
    const show = async (intent: GameEdit) => {
      let answer: GamePicture | null = null;
      try {
        answer = await send(intent);
      } finally {
        if (!answer) setRestored({ from: picture, picture: { ...picture } });
      }
    };
    return {
      game: { picture, edit: send },
      onMove: (move: Move) =>
        show({ type: "PlayMove", revision: picture.revision, ...move }),
      onShapes: (shapes: Shapes) => show({ type: "SetShapes", ...shapes }),
    };
  }, [picture, send]);
  const variations = variationTools(
    picture,
    (type) =>
      send({
        type: "EditMove",
        revision: picture.revision,
        editRevision: picture.editRevision,
        place: picture.place,
        action: { type },
      }),
    // An edit of a move needs a move, and the start position has none.
    picture.place.length === 0,
  );
  useLeaveField(focused);
  // A layout effect, so that a key right after a new picture is drawn starts from that picture.
  useLayoutEffect(() => {
    if (!focused) return;
    const act = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (isSaveKey(event)) {
        event.preventDefault();
        onSave();
        return;
      }
      if (
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        event.isComposing ||
        takesKeys(event.target) ||
        document.querySelector('dialog[open], [role="menu"], :popover-open')
      )
        return;
      const place = placeAfterStep(event.key, picture);
      if (!place) return;
      event.preventDefault();
      send({ type: "GoTo", place });
    };
    document.addEventListener("keydown", act);
    return () => document.removeEventListener("keydown", act);
  }, [focused, picture, send, onSave]);

  return (
    <BoardIdentity value={identity}>
      <FaceIdentity value={identity}>
        <div
          className={workspace}
          data-piece-set="cburnett"
          data-board-palette="fjord"
        >
          <div
            className={tiles}
            data-panel={panel?.shown || undefined}
            data-engine={!!engine || undefined}
          >
            <section className={`${tile} ${boardTile}`} aria-label="Board">
              <GameBoard
                picture={picture}
                bottomSide={bottomSide}
                flip={{ name: "Turn the board", run: turnBoard }}
                focused={focused}
                goTo={(place) => send({ type: "GoTo", place })}
              >
                <Board
                  picture={
                    restored.from === picture ? restored.picture : picture
                  }
                  repertoire={undefined}
                  bottomSide={bottomSide}
                  focused={focused}
                  inert={false}
                  menuWithoutTile
                  keepsNextMove
                  onFlip={turnBoard}
                  onMove={onMove}
                  onShapes={onShapes}
                />
              </GameBoard>
            </section>
            <section className={tile} aria-label="Notation">
              <NotationTools groups={[variations]} />
              <NotationFace game={game} focused={focused} variationMenuOnly />
            </section>
            {engine && <div className={tile}>{engine}</div>}
            <section
              className={tile}
              aria-label="Comments"
              hidden={panel?.shown}
            >
              <AnnotationPanel
                picture={picture}
                onAnnotate={send}
                commentOnly
              />
            </section>
            {panel && (
              <div className={tile} hidden={!panel.shown}>
                {panel.content}
              </div>
            )}
          </div>
        </div>
      </FaceIdentity>
    </BoardIdentity>
  );
}
