import { Funnel } from "lucide-react";
import { Choices } from "./DatabaseChoices";
import styles from "./DatabasePane.module.css";
import type { Years } from "./positionSearch";

const { year, bounds } = styles;

export function YearFilter({
  range,
  apply,
  column,
  combined,
}: {
  range: Years | null;
  apply: (next: Years) => void;
  column?: string;
  combined?: boolean;
}) {
  const { since, until } = range ?? {};
  const active = !range || since !== undefined || until !== undefined;
  const action = column ? `Filter ${column} by year` : "Filter by year";
  const label = !range
    ? "Mixed years"
    : since && until
      ? `${since}–${until}`
      : since
        ? `≥ ${since}`
        : until
          ? `≤ ${until}`
          : "All years";
  return (
    <Choices
      label={action}
      title={`${combined ? "Filter all sources by year" : action} · ${label}`}
      active={active}
      className={year}
      opener={
        <>
          <Funnel size={14} aria-hidden="true" />
          {(column || active) && <span>{label}</span>}
        </>
      }
    >
      <form
        className={bounds}
        key={label}
        onSubmit={(event) => {
          event.preventDefault();
          const form = event.currentTarget;
          const values = new FormData(form);
          const first = Number(values.get("since"));
          const last = Number(values.get("until"));
          if (first && last && first > last) {
            const input =
              form.querySelector<HTMLInputElement>('[name="until"]');
            input?.setCustomValidity(
              "The end year must be at least the start year.",
            );
            input?.reportValidity();
            input?.setCustomValidity("");
            return;
          }
          form.closest("fieldset")?.hidePopover();
          apply({
            ...(first && { since: first }),
            ...(last && { until: last }),
          });
        }}
      >
        {(column || combined) && (
          <strong title={column}>{column ?? "Apply to all sources"}</strong>
        )}
        <label>
          From
          <input
            type="number"
            aria-label="From year"
            name="since"
            min="1"
            max="9999"
            defaultValue={since}
          />
        </label>
        <label>
          Through
          <input
            type="number"
            aria-label="Through year"
            name="until"
            min="1"
            max="9999"
            defaultValue={until}
          />
        </label>
        <button
          type="button"
          onClick={(event) => {
            event.currentTarget.closest("fieldset")?.hidePopover();
            apply({});
          }}
        >
          All years
        </button>
        <button type="submit">Apply</button>
      </form>
    </Choices>
  );
}
