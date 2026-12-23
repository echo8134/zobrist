import { ChevronDown, type LucideIcon } from "lucide-react";
import { type ReactNode, use, useRef, useState } from "react";
import { OptionsArrow } from "../component";
import { Menu, type MenuEntries } from "./Menu";
import styles from "./ToolbarButton.module.css";

const { group } = styles;

export function ToolbarButton({
  icon: Icon,
  label,
  text,
  title,
  active,
  run,
  opensMenu = false,
  optionsLabel,
  entries,
  onOpen,
  children,
}: {
  icon: LucideIcon;
  label: string;
  /** Stands beside the icon. */
  text?: string;
  title?: string;
  active: boolean;
  run: (() => void) | undefined;
  /** The main button opens the menu too, for a host that needs a choice before it can run. */
  opensMenu?: boolean;
  optionsLabel: string;
  entries: MenuEntries;
  onOpen?: () => void;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const buttons = useRef<HTMLDivElement>(null);
  const ownArrow = useRef<HTMLButtonElement>(null);
  const arrow = use(OptionsArrow) ?? ownArrow;
  const toggle = () => {
    if (!open) onOpen?.();
    setOpen(!open);
  };
  return (
    <div className={group} ref={buttons}>
      <button
        type="button"
        aria-label={label}
        title={opensMenu ? undefined : (title ?? label)}
        aria-description={opensMenu ? title : undefined}
        aria-pressed={active}
        aria-haspopup={opensMenu ? "menu" : undefined}
        aria-expanded={opensMenu ? open : undefined}
        disabled={!run}
        onClick={opensMenu ? toggle : run}
      >
        <Icon aria-hidden="true" />
        {text && <span>{text}</span>}
      </button>
      <button
        type="button"
        ref={arrow}
        aria-label={optionsLabel}
        title={text ? undefined : optionsLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={toggle}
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
