import { createContext, type Dispatch, type SetStateAction } from "react";
import type { Change, Shown } from "../board/tabs";

type Step = "Opened Files" | "Opened a board" | "Opened Settings";
export type Recording = { active: boolean; steps: readonly Step[] };

export const noSteps: Recording = { active: false, steps: [] };

/** The window has one recording, which all its Assistant tabs share. */
export const FeedbackSteps = createContext<{
  recording: Recording;
  setRecording: Dispatch<SetStateAction<Recording>>;
}>({ recording: noSteps, setRecording: () => {} });

function stepAt(shown: Shown): Step | undefined {
  if (shown.shownTab !== undefined) return "Opened a board";
  if (
    shown.documentPath !== undefined ||
    shown.pages?.some((tab) => tab.picker && tab.id === shown.shownPage)
  )
    return undefined;
  if (shown.page === "Home") return "Opened Files";
  return shown.page === "Settings" ? "Opened Settings" : undefined;
}

export function recordVisit(
  recording: Recording,
  change: Change,
  before: Shown,
  after: Shown,
): Recording {
  // Browsing to the next game replaces the board in place, so it is no visit.
  if (
    !recording.active ||
    (change.type === "openTab" && change.replace !== undefined)
  )
    return recording;
  const step = stepAt(after);
  if (!step || (step === stepAt(before) && before.shownTab === after.shownTab))
    return recording;
  return { ...recording, steps: [...recording.steps, step].slice(-20) };
}
