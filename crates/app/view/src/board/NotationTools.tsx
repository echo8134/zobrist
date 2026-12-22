import { Ellipsis, type LucideIcon } from "lucide-react";
import { useRef, useState } from "react";
import { IconButton } from "../controls/IconButton";
import { Menu, type MenuAction } from "../controls/Menu";
import styles from "./NotationTools.module.css";

const { notationTools, group, compact: compactControls } = styles;

type Button = MenuAction & {
  icon: LucideIcon;
  run: (clickCount: number) => void;
};
export function NotationTools({
  groups,
  compact = false,
}: {
  groups: readonly Button[][];
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const tools = useRef<HTMLDivElement>(null);
  if (compact)
    return (
      <div ref={tools} className={compactControls}>
        <button
          type="button"
          aria-label="Notation tools"
          title="Notation tools"
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <Ellipsis aria-hidden="true" />
        </button>
        {open && (
          <Menu
            name="Notation tools"
            placement={{ titles: tools }}
            entries={groups.flatMap((buttons, index) => [
              ...(index ? [{ separator: String(index) }] : []),
              ...buttons,
            ])}
            onClose={(reason) => {
              if (reason === "dismiss")
                tools.current?.querySelector("button")?.focus();
              setOpen(false);
            }}
          />
        )}
      </div>
    );
  return (
    <div className={notationTools}>
      {groups.map((buttons) => (
        <div key={buttons[0]?.name} className={group}>
          {buttons.map(({ name, icon, disabled, run }) => (
            <IconButton
              key={name}
              name={name}
              icon={icon}
              disabled={disabled}
              onClick={({ detail }) => run(detail)}
            />
          ))}
        </div>
      ))}
    </div>
  );
}
