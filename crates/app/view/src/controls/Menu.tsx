import { useLayoutEffect, useRef } from "react";
import styles from "./Menu.module.css";

const { menu: menuList } = styles;

export type MenuAction = {
  name: string;
  shortcut?: string;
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

  return (
    <div
      ref={menu}
      role="menu"
      aria-label={name}
      tabIndex={-1}
      className={menuList}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        event.preventDefault();
        event.stopPropagation();
        const enabled = Array.from(
          event.currentTarget.querySelectorAll<HTMLButtonElement>(
            "button:enabled",
          ),
        );
        const focused = document.activeElement;
        const current =
          focused instanceof HTMLButtonElement ? enabled.indexOf(focused) : -1;
        const next =
          event.key === "ArrowDown"
            ? (enabled[current + 1] ?? enabled[0])
            : (enabled[current - 1] ?? enabled.at(-1));
        next?.focus();
      }}
    >
      {entries.map((entry) => {
        if ("separator" in entry) {
          return <hr key={entry.separator} />;
        }
        return (
          <button
            key={entry.name}
            type="button"
            role="menuitem"
            aria-label={entry.name}
            tabIndex={-1}
            disabled={entry.disabled}
            onClick={() => {
              onClose();
              entry.run();
            }}
          >
            {entry.name}
            {entry.shortcut && <span> {entry.shortcut}</span>}
          </button>
        );
      })}
    </div>
  );
}
