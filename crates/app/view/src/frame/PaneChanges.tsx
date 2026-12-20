import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import type { Boards } from "../board/BoardPage";
import {
  apply,
  type Change,
  focusOf,
  type Shown,
  sameTab,
  save,
  settleBoard,
  type Tab,
} from "../board/tabs";
import { isSaveKey } from "../component";
import { ask } from "../ipc";
import styles from "./Frame.module.css";

const { waiting } = styles;

export function hasUnappliedInput(tab: Tab) {
  const { panel, picture, pasteDraft } = tab;
  if (panel?.type === "paste") return !!panel.text.trim();
  if (panel?.type === "setup") {
    const { pending, raw, position } = panel.draft;
    if (pending || raw || position.fen !== picture.fen) return true;
  }
  return !!pasteDraft?.trim();
}

type Replacement = Extract<
  Change,
  { type: "placeTab" | "placePage" | "backInTab" }
>;

type PendingReplacement = {
  game: number;
  finish: (afterSaveAs?: boolean) => void;
};

/** Navigation or a drop can retire a board without activating its tab first. */
export function usePaneChanges(
  newest: RefObject<Shown>,
  boards: Boards,
  hasTileDraft: (game: number) => boolean,
) {
  const [question, setQuestion] = useState<PendingReplacement>();
  const [saveAs, setSaveAs] = useState<PendingReplacement>();
  const [saving, setSaving] = useState(false);
  const pending = useRef(0);
  const { change, now } = boards;
  function hasDraft(game: number) {
    const tab = now(game);
    return (tab && hasUnappliedInput(tab)) || hasTileDraft(game);
  }
  const destinationOpen = saveAs && now(saveAs.game)?.gameData === "openToSave";
  useLayoutEffect(() => {
    if (saveAs && !destinationOpen) setSaveAs(undefined);
  }, [saveAs, destinationOpen]);
  function replace(action: Replacement) {
    if (question || saveAs) return;
    const request = ++pending.current;
    const before = newest.current;
    const after = apply(before, action);
    const removed = before.tabs.find(
      (tab) => !after.tabs.some((each) => each.game === tab.game),
    );
    if (!removed) {
      change(action);
      return;
    }
    if (before.asksToClose !== undefined) return;
    const { game } = removed;
    const stillHere = (afterSaveAs = false) => {
      const current = newest.current;
      return (
        pending.current === request &&
        !document.body.inert &&
        sameTab(
          afterSaveAs ? { board: game } : focusOf(before),
          focusOf(current),
        ) &&
        current.asksToClose === undefined &&
        now(game) &&
        !apply(current, action).tabs.some((tab) => tab.game === game)
      );
    };
    const finish = (afterSaveAs = false) => {
      setQuestion(undefined);
      if (!stillHere(afterSaveAs)) return;
      change(action);
      void ask({ type: "CloseGame", game });
    };
    async function check() {
      await settleBoard(game, now);
      if (!stillHere()) return;
      if (now(game)?.picture.unsaved || hasDraft(game))
        setQuestion({ game, finish });
      else finish();
    }
    void check();
  }
  const cancel = () => setQuestion(undefined);
  const saveFirst = async () => {
    if (!question || saving) return;
    const { game, finish } = question;
    if (hasDraft(game) || !now(game)?.picture.file) {
      cancel();
      change({ type: "showTab", game });
      if (!hasDraft(game)) {
        setSaveAs(question);
        change({ type: "setGameData", game, gameData: "openToSave" });
      }
      return;
    }
    setSaving(true);
    try {
      if (await save(game, "Save", undefined, now, change)) {
        const path = now(game)?.picture.file?.path;
        if (path) boards.app.tell("gamesWritten", { path });
        if (!now(game)?.picture.unsaved && !hasDraft(game)) finish();
      } else {
        cancel();
        change({ type: "showTab", game });
      }
    } finally {
      setSaving(false);
    }
  };
  const prompt = question && (
    <dialog
      className={waiting}
      aria-labelledby="replace-message"
      data-block-file-drop=""
      ref={(dialog) => {
        if (dialog && !dialog.open) dialog.showModal();
      }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (isSaveKey(event.nativeEvent)) event.preventDefault();
      }}
      onCancel={(event) => {
        if (saving) event.preventDefault();
        else cancel();
      }}
    >
      <p id="replace-message">
        Board{" "}
        {newest.current.tabs.findIndex((tab) => tab.game === question.game) + 1}{" "}
        has unsaved changes.
      </p>
      <button
        type="button"
        className="actionButton"
        disabled={saving}
        onClick={cancel}
      >
        Cancel
      </button>
      <button
        type="button"
        className="actionButton"
        disabled={saving}
        onClick={saveFirst}
      >
        {hasDraft(question.game)
          ? "Keep editing"
          : now(question.game)?.picture.file
            ? "Save"
            : "Save…"}
      </button>
      <button
        type="button"
        className="actionButton"
        disabled={saving}
        onClick={() => question.finish()}
      >
        Discard
      </button>
    </dialog>
  );
  return {
    prompt,
    afterSave: (game: number) => {
      if (saveAs?.game !== game) return;
      return () => {
        if (!now(game)?.picture.unsaved && !hasDraft(game)) saveAs.finish(true);
      };
    },
    edit: (action: Change) => {
      if (
        action.type === "placePage" ||
        action.type === "placeTab" ||
        action.type === "backInTab"
      )
        replace(action);
      else change(action);
    },
  };
}
