import { type ReactNode, type RefObject, useId, useRef } from "react";
import type { DatabaseEntry } from "../../generated/DatabaseEntry";
import styles from "./Comparison.module.css";
import {
  cloudSource,
  explorerAt,
  explorerKey,
  explorerSources,
  type positionSearch,
} from "./positionSearch";

const { dropdown } = styles;

export function Choices({
  trigger,
  label,
  title = label,
  active,
  className,
  opener,
  children,
}: {
  trigger?: RefObject<HTMLButtonElement | null>;
  label: string;
  title?: string;
  active?: boolean;
  className?: string | undefined;
  opener: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  const menu = useRef<HTMLFieldSetElement>(null);
  return (
    <>
      <button
        type="button"
        ref={trigger}
        aria-label={label}
        title={title}
        className={className}
        aria-pressed={active}
        popoverTarget={id}
        onClick={(event) => {
          const element = menu.current;
          if (!element) return;
          element.querySelector("form")?.reset();
          const { left, top, bottom } =
            event.currentTarget.getBoundingClientRect();
          // Keep the native popover outside tile clipping, even on the last row.
          const above = top > window.innerHeight - bottom;
          element.style.insetBlockStart = above ? "auto" : `${bottom}px`;
          element.style.insetBlockEnd = above
            ? `${window.innerHeight - top}px`
            : "auto";
          element.style.maxHeight = `${above ? top : window.innerHeight - bottom}px`;
          element.style.left = `min(${left}px, 100vw - var(--collection-width))`;
        }}
      >
        {opener}
      </button>
      <fieldset
        className={dropdown}
        ref={menu}
        id={id}
        popover="auto"
        aria-label={label}
      >
        {children}
      </fieldset>
    </>
  );
}

export function ReferenceSelect({
  entries,
  value,
  view,
}: {
  entries: DatabaseEntry[];
  value: string;
  view: ReturnType<typeof positionSearch>;
}) {
  const online = explorerAt(value);
  return (
    <select
      aria-label="Reference database"
      value={value}
      title={
        online
          ? "Look up this board's position on Lichess"
          : value === cloudSource
            ? "Look up this board's position in a Zobrist Cloud collection"
            : value
      }
      onChange={(event) => {
        const key = event.target.value;
        const source = explorerAt(key);
        if (key === cloudSource) view.setCloud();
        else if (source) view.setExplorer(source);
        else view.select(key);
      }}
    >
      {!value && (
        <option value="" disabled>
          Choose database
        </option>
      )}
      {entries.map(({ path, name }) => (
        <option key={path} value={path} title={path}>
          {entries.some(
            (other) => other.name === name && other.path !== path,
          ) ||
          explorerSources.some(
            (source) => name.replace(/\.zobrist$/i, "") === `Lichess ${source}`,
          )
            ? path
            : name}
        </option>
      ))}
      <optgroup label="Send this position to Lichess">
        {explorerSources.map((source) => (
          <option key={source} value={explorerKey(source)}>
            Lichess {source}
          </option>
        ))}
      </optgroup>
      <option value={cloudSource}>Zobrist Cloud</option>
    </select>
  );
}
