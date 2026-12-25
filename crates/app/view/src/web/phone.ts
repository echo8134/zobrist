import { useEffect, useEffectEvent, useState } from "react";

/**
 * A narrow window, or a phone held sideways, which is wide but too low for tiles. So turning a
 * phone keeps the view, and with it a page that lies over the board.
 */
export const phoneQuery =
  "(max-width: 760px), (max-height: 500px) and (pointer: coarse)";

/**
 * Whether the window has room only for the phone view of the app. The other view knows only the
 * games, so `finish` puts what the player is still writing into them before the views change.
 */
export function usePhoneView(finish: () => void) {
  const finishNow = useEffectEvent(finish);
  const [phone, setPhone] = useState(() => matchMedia(phoneQuery).matches);
  useEffect(() => {
    const window = matchMedia(phoneQuery);
    const change = () => {
      const focused = document.activeElement;
      if (focused instanceof HTMLElement) focused.blur();
      finishNow();
      setPhone(window.matches);
    };
    window.addEventListener("change", change);
    return () => window.removeEventListener("change", change);
  }, []);
  return phone;
}
