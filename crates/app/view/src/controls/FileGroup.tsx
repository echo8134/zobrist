import { ChevronDown, ChevronRight } from "lucide-react";
import { type ReactNode, useState } from "react";
import styles from "./FileGroup.module.css";

const { group } = styles;

export function FileGroup({
  label,
  count,
  searching,
  tools,
  children,
}: {
  label: string;
  count: number;
  searching: boolean;
  tools?: ReactNode;
  children: ReactNode;
}) {
  const [collapsed, setCollapsed] = useState(false);
  if (!count) return null;
  const open = searching || !collapsed;
  const Icon = open ? ChevronDown : ChevronRight;
  return (
    <section className={group} aria-label={label}>
      <div>
        <h2>
          <button
            type="button"
            aria-expanded={open}
            disabled={searching}
            onClick={() => setCollapsed(!collapsed)}
          >
            <Icon aria-hidden="true" />
            {label} <span>{count}</span>
          </button>
        </h2>
        {open && tools}
      </div>
      {open && children}
    </section>
  );
}
