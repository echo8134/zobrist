import { Check } from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import styles from "./Menu.module.css";

const { menu: menuList } = styles;

export type MenuAction = {
  name: string;
  shortcut?: string;
  checked?: boolean;
  disabled: boolean;
  run: () => void;
};

export type MenuEntries = readonly (MenuAction | { separator: string })[];

export function Menu({
  name,
  entries,
  onClose,
}: {
  name: string;
  entries: MenuEntries;
  onClose: () => void;
}) {
  const menu = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => menu.current?.focus(), []);

  useLayoutEffect(() => {
    const element = menu.current;
    if (element === null) return;
    const handleKey = (event: KeyboardEvent) => {
      switch (event.key) {
        case "Escape":
          onClose();
          break;
        case "ArrowDown":
        case "ArrowUp": {
          const enabled = Array.from(
            element.querySelectorAll<HTMLButtonElement>("button:enabled"),
          );
          const focused = document.activeElement;
          const current =
            focused instanceof HTMLButtonElement
              ? enabled.indexOf(focused)
              : -1;
          const next =
            event.key === "ArrowDown"
              ? (enabled[current + 1] ?? enabled[0])
              : (enabled[current - 1] ?? enabled.at(-1));
          next?.focus();
          break;
        }
        case "ArrowLeft":
        case "ArrowRight":
        case "Home":
        case "End":
          break;
        default:
          return;
      }
      event.preventDefault();
      event.stopPropagation();
    };
    // A disabled menu item can lose focus. Capture these keys before the board sees them.
    document.addEventListener("keydown", handleKey, true);
    return () => document.removeEventListener("keydown", handleKey, true);
  }, [onClose]);

  return (
    <div
      ref={menu}
      role="menu"
      aria-label={name}
      tabIndex={-1}
      className={menuList}
    >
      {entries.map((entry) => {
        if ("separator" in entry) {
          return <hr key={entry.separator} />;
        }
        const semantics =
          entry.checked === undefined
            ? { role: "menuitem" }
            : { role: "menuitemcheckbox", "aria-checked": entry.checked };
        return (
          <button
            key={entry.name}
            type="button"
            {...semantics}
            aria-label={entry.name}
            tabIndex={-1}
            disabled={entry.disabled}
            onClick={() => {
              onClose();
              entry.run();
            }}
          >
            {entry.checked && <Check aria-hidden="true" />}
            {entry.name}
            {entry.shortcut && <span> {entry.shortcut}</span>}
          </button>
        );
      })}
    </div>
  );
}
