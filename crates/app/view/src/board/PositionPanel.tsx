import type { ReactNode } from "react";
import { ask } from "../ipc";
import { PositionSetupPanel } from "./PositionSetupPanel";
import styles from "./PositionTools.module.css";
import type { SetupEdit } from "./positionSetup";
import type { Change, PositionPanelState, Tab } from "./tabs";

const { actions, pastePanel, pgnField, problem, textButton } = styles;

/** The panel of a mode of the board, in place of the tool row and the faces. */
export function PositionPanel({
  tab,
  change,
  onEditSetup,
}: {
  tab: Tab;
  change: (change: Change) => void;
  onEditSetup: (edit: SetupEdit) => void;
}) {
  const { game, panel } = tab;
  const setPanel = (next: PositionPanelState | undefined) =>
    change({ type: "setPanel", game, panel: next });
  let controls: ReactNode = null;
  if (panel?.type === "setup") {
    controls = (
      <PositionSetupPanel
        setup={panel.draft}
        refused={panel.status === "refused"}
        onChoose={(tool) =>
          setPanel({ ...panel, draft: { ...panel.draft, tool } })
        }
        onEdit={onEditSetup}
        onCancel={() => setPanel(undefined)}
        onUse={async () => {
          setPanel({ ...panel, status: "pending" });
          const description = await (panel.draft.pending ?? panel.draft);
          const { change: answer } = await ask({
            type: "SetStartPosition",
            game,
            fen: description.position.fen,
          });
          if (answer?.refused) {
            setPanel({
              type: "setup",
              draft: { ...description, tool: panel.draft.tool },
              status: "refused",
            });
          } else if (answer !== null) {
            change({ type: "drawPicture", game, picture: answer.picture });
            setPanel(undefined);
          }
        }}
      />
    );
  } else if (panel?.type === "paste") {
    controls = (
      <div className={pastePanel}>
        <label>
          PGN text
          <textarea
            className={pgnField}
            value={panel.text}
            spellCheck={false}
            onChange={({ currentTarget }) =>
              setPanel({ type: "paste", text: currentTarget.value })
            }
          />
        </label>
        {panel.status === "refused" && (
          <p className={problem} role="alert">
            This text holds no game.
          </p>
        )}
        <div className={actions}>
          <button
            type="button"
            className={textButton}
            onClick={async () => {
              setPanel({ ...panel, status: "pending" });
              const { opened } = await ask({
                type: "OpenPgnText",
                text: panel.text,
              });
              if (opened === null) {
                setPanel({ ...panel, status: "refused" });
              } else {
                setPanel(undefined);
                change({
                  type: "openTab",
                  origin: game,
                  game: opened.game,
                  picture: opened.picture,
                  openingProblem: opened.problem,
                });
              }
            }}
          >
            Open as new game
          </button>
          <button
            type="button"
            className={textButton}
            onClick={() => setPanel(undefined)}
          >
            Cancel
          </button>
        </div>
      </div>
    );
  }
  return controls;
}
