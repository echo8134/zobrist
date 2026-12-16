import { Funnel } from "lucide-react";
import { use, useSyncExternalStore } from "react";
import { FaceIdentity } from "../../component";
import { Choices } from "./DatabaseChoices";
import styles from "./DatabasePane.module.css";
import { positionSearch } from "./positionSearch";

const { year, bounds } = styles;

export function YearFilter() {
  const { subscribe, years, filterYears } = positionSearch(use(FaceIdentity));
  const { since, until } = useSyncExternalStore(subscribe, years);
  const active = since !== undefined || until !== undefined;
  const label =
    since && until
      ? `${since}–${until}`
      : since
        ? `≥ ${since}`
        : until
          ? `≤ ${until}`
          : "All years";
  return (
    <Choices
      label="Filter by year"
      title={`Filter by year · ${label}`}
      active={active}
      className={year}
      opener={
        <>
          <Funnel size={14} aria-hidden="true" />
          {active && <span>{label}</span>}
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
          filterYears({
            ...(first && { since: first }),
            ...(last && { until: last }),
          });
        }}
      >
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
            filterYears({});
          }}
        >
          All years
        </button>
        <button type="submit">Apply</button>
      </form>
    </Choices>
  );
}
