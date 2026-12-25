import { useSyncExternalStore } from "react";

/**
 * A narrow window, or a phone held sideways, which is wide but too low for tiles. So turning a
 * phone keeps the view, and with it a page that lies over the board.
 */
export const phoneQuery =
  "(max-width: 760px), (max-height: 500px) and (pointer: coarse)";

function watch(changed: () => void) {
  const window = matchMedia(phoneQuery);
  const change = () => {
    // The other view knows only the games, so a comment that is still a draft goes into its game.
    document
      .querySelector<HTMLElement>("[data-comment-tools] button:last-child")
      ?.click();
    const focused = document.activeElement;
    if (focused instanceof HTMLElement) focused.blur();
    changed();
  };
  window.addEventListener("change", change);
  return () => window.removeEventListener("change", change);
}

/** Whether the window has room only for the phone view of the app. */
export function usePhoneView() {
  return useSyncExternalStore(watch, () => matchMedia(phoneQuery).matches);
}
