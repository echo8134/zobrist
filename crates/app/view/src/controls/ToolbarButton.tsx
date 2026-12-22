import { ChevronDown, type LucideIcon } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { Menu, type MenuEntries } from "./Menu";
import styles from "./ToolbarButton.module.css";

const { group } = styles;

export function ToolbarButton({
  icon: Icon,
  label,
  title,
  active,
  run,
  optionsLabel,
  entries,
  onOpen,
  children,
}: {
  icon: LucideIcon;
  label: string;
  title?: string;
  active: boolean;
  run: (() => void) | undefined;
  optionsLabel: string;
  entries: MenuEntries;
  onOpen?: () => void;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const buttons = useRef<HTMLDivElement>(null);
  const arrow = useRef<HTMLButtonElement>(null);
  return (
    <div className={group} ref={buttons}>
      <button
        type="button"
        aria-label={label}
        title={title ?? label}
        aria-pressed={active}
        disabled={!run}
        onClick={run}
      >
        <Icon aria-hidden="true" />
      </button>
      <button
        type="button"
        ref={arrow}
        aria-label={optionsLabel}
        title={optionsLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          if (!open) onOpen?.();
          setOpen(!open);
        }}
      >
        <ChevronDown aria-hidden="true" />
      </button>
      {open && (
        <Menu
          name={optionsLabel}
          placement={{ titles: buttons }}
          entries={entries}
          onClose={(reason) => {
            setOpen(false);
            if (reason === "dismiss") arrow.current?.focus();
          }}
        />
      )}
      {children}
    </div>
  );
}
