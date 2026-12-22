import styles from "./DateRange.module.css";

const { range } = styles;

/** Two UTC dates. Both of them belong to the range. */
export function DateRange({
  from,
  to,
  disabled,
  onChange,
}: {
  from: string;
  to: string;
  disabled: boolean;
  onChange: (from: string, to: string) => void;
}) {
  return (
    <div className={range}>
      <label>
        From
        <input
          type="date"
          required
          value={from}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value, to)}
        />
      </label>
      <label>
        To
        <input
          type="date"
          required
          value={to}
          disabled={disabled}
          onChange={(event) => onChange(from, event.target.value)}
        />
      </label>
    </div>
  );
}

export function reversedDates(from: string, to: string) {
  return from !== "" && to !== "" && from > to;
}
