import { SlidersHorizontal } from "lucide-react";
import { use, useReducer, useSyncExternalStore } from "react";
import { FaceIdentity } from "../../component";
import { Choices } from "./DatabaseChoices";
import styles from "./DatabasePane.module.css";
import { type OnlineFilters, positionSearch } from "./positionSearch";

const { year, onlineForm, group, toggles, dates, buttons } = styles;
type Selection = Required<Pick<OnlineFilters, "speeds" | "ratings">>;
const speeds: Selection["speeds"] = [
  "ultraBullet",
  "bullet",
  "blitz",
  "rapid",
  "classical",
  "correspondence",
];
const ratings: Selection["ratings"] = [
  0, 1000, 1200, 1400, 1600, 1800, 2000, 2200, 2500,
];

function ratingRange(value: Selection["ratings"][number]) {
  const next = ratings[ratings.indexOf(value) + 1];
  if (!value) return "<1000";
  return next ? `${value}–${next - 1}` : "2500+";
}

function speedName(value: Selection["speeds"][number]) {
  return value === "ultraBullet"
    ? "UltraBullet"
    : value.charAt(0).toUpperCase() + value.slice(1);
}

function month(year: number | undefined, number: number | undefined) {
  return year && number
    ? `${String(year).padStart(4, "0")}-${String(number).padStart(2, "0")}`
    : "";
}

function Groups<T extends string | number>({
  label,
  values,
  names,
  selected,
  change,
}: {
  label: string;
  values: T[];
  names: (value: T) => string;
  selected: T[];
  change: (values: T[]) => void;
}) {
  return (
    <fieldset className={group} aria-label={label}>
      <strong>{label}</strong>
      <button
        type="button"
        aria-label={`Select all ${label.toLowerCase()}`}
        onClick={() => change(values)}
      >
        All
      </button>
      <button
        type="button"
        aria-label={`Clear ${label.toLowerCase()}`}
        onClick={() => change([])}
      >
        Clear
      </button>
      <div className={toggles}>
        {values.map((value) => {
          const checked = selected.includes(value);
          const name = names(value);
          return (
            <button
              type="button"
              key={value}
              aria-pressed={checked}
              aria-label={name}
              title={name}
              onClick={() =>
                change(
                  values.filter((item) =>
                    item === value ? !checked : selected.includes(item),
                  ),
                )
              }
            >
              {name === "Correspondence" ? "Corresp." : name}
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}

export function OnlineFilter() {
  const view = positionSearch(use(FaceIdentity));
  const applied = useSyncExternalStore(view.subscribe, view.online);
  const initial = {
    speeds: applied.speeds ?? speeds,
    ratings: applied.ratings ?? ratings,
  };
  const [draft, update] = useReducer(
    (current: Selection, change: Partial<Selection>) => ({
      ...current,
      ...change,
    }),
    initial,
  );
  const since = month(applied.since, applied.sinceMonth);
  const until = month(applied.until, applied.untilMonth);
  const summary = [
    applied.speeds?.map(speedName).join(", "),
    applied.ratings?.map(ratingRange).join(", "),
    since && `From ${since}`,
    until && `Through ${until}`,
  ]
    .filter(Boolean)
    .join(" · ");
  const empty = !draft.speeds.length || !draft.ratings.length;
  return (
    <Choices
      label="Online filters"
      title={
        summary ||
        "Filter online games by time control, average rating and month"
      }
      className={year}
      active={Boolean(summary)}
      opener={
        <>
          <SlidersHorizontal size={14} aria-hidden="true" />
          <span>{summary || "Filters"}</span>
        </>
      }
    >
      <form
        className={onlineForm}
        key={summary}
        onReset={() => update(initial)}
        onSubmit={(event) => {
          event.preventDefault();
          const form = event.currentTarget;
          const values = new FormData(form);
          const first = String(values.get("since"));
          const last = String(values.get("until"));
          if (empty) return;
          if (first && last && first > last) {
            const end = form.querySelector<HTMLInputElement>('[name="until"]');
            end?.setCustomValidity(
              "The end month must be at least the start month.",
            );
            end?.reportValidity();
            end?.setCustomValidity("");
            return;
          }
          form.closest("fieldset")?.hidePopover();
          view.filterOnline({
            ...(draft.speeds.length < speeds.length && {
              speeds: draft.speeds,
            }),
            ...(draft.ratings.length < ratings.length && {
              ratings: draft.ratings,
            }),
            ...(first && {
              since: Number(first.slice(0, 4)),
              sinceMonth: Number(first.slice(5)),
            }),
            ...(last && {
              until: Number(last.slice(0, 4)),
              untilMonth: Number(last.slice(5)),
            }),
          });
        }}
      >
        <Groups
          label="Time controls"
          values={speeds}
          names={speedName}
          selected={draft.speeds}
          change={(speeds) => update({ speeds })}
        />
        <Groups
          label="Average rating"
          values={ratings}
          names={ratingRange}
          selected={draft.ratings}
          change={(ratings) => update({ ratings })}
        />
        <div className={dates}>
          {(["since", "until"] as const).map((name) => (
            <label key={name}>
              {name === "since" ? "From" : "Through"}
              <input
                type="month"
                name={name}
                min="0001-01"
                max="9999-12"
                placeholder="YYYY-MM"
                pattern="(?!0000)[0-9]{4}-(0[1-9]|1[0-2])"
                defaultValue={name === "since" ? since : until}
              />
            </label>
          ))}
        </div>
        {empty && (
          <span role="alert">
            Choose at least one time control and rating group.
          </span>
        )}
        <div className={buttons}>
          <button
            type="button"
            onClick={(event) => {
              event.currentTarget.closest("fieldset")?.hidePopover();
              view.filterOnline({});
            }}
          >
            Reset
          </button>
          <button type="submit" disabled={empty}>
            Apply
          </button>
        </div>
      </form>
    </Choices>
  );
}
