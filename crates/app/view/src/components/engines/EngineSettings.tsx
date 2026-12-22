import { ChevronDown, RotateCcw, Settings, X } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { isSaveKey } from "../../component";
import type { EngineOption } from "../../generated/EngineOption";
import styles from "./EngineSettings.module.css";

const {
  dialog,
  heading,
  close,
  body,
  section,
  row,
  primary,
  slider,
  hint,
  chevron,
  actions,
  save,
} = styles;

const number = new Intl.NumberFormat("en-US");

// Some engines advertise limits far beyond the resources of a desktop.
// The number field always uses the full range supplied by the engine.
export function sliderMaximum(option: EngineOption, processors: number) {
  const { kind, name, min, max } = option;
  if (kind !== "spin" || min === null || max === null) return null;
  const key = name.toLowerCase();
  if (key !== "threads" && key !== "hash") return null;
  const limit = Math.min(max, key === "threads" ? processors : 1024);
  return limit > min ? limit : null;
}

function invalidNumber({ kind, value, min, max }: EngineOption) {
  return (
    kind === "spin" &&
    (value === "" ||
      !Number.isSafeInteger(Number(value)) ||
      (min !== null && Number(value) < min) ||
      (max !== null && Number(value) > max))
  );
}

export function engineOverrides(options: EngineOption[]) {
  const values: [string, string][] = [];
  for (const option of options) {
    if (option.managed !== null || option.kind === "button") continue;
    if (invalidNumber(option)) return undefined;
    const value =
      option.kind === "spin" ? String(Number(option.value)) : option.value;
    if (value !== option.initial) values.push([option.name, value]);
  }
  return Object.fromEntries(values);
}

type Props = {
  name: string;
  path: string;
  options: EngineOption[];
  saving: boolean;
  error: string;
  onCancel: () => void;
  onSave: (values: Record<string, string>) => void;
};

export function EngineSettings({
  name,
  path,
  options,
  saving,
  error,
  onCancel,
  onSave,
}: Props) {
  const title = useId();
  const engine = useId();
  const modal = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = modal.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  const [draft, setDraft] = useState(options);
  const overrides = engineOverrides(draft);
  const editable = draft.filter(
    (option) => option.managed === null && option.kind !== "button",
  );
  const performance = editable.filter(
    (option) =>
      option.kind === "spin" &&
      ["threads", "hash"].includes(option.name.toLowerCase()),
  );
  const advanced = editable.filter((option) => !performance.includes(option));
  const managed = draft.filter((option) => !editable.includes(option));
  const lines = managed.find(
    (option) => option.name.toLowerCase() === "multipv",
  );
  const remaining = managed.filter((option) => option !== lines);

  function field(option: EngineOption) {
    return (
      <OptionField
        key={option.name}
        option={option}
        performance={performance.includes(option)}
        onChange={(value) =>
          setDraft(
            draft.map((item) => (item === option ? { ...item, value } : item)),
          )
        }
      />
    );
  }

  return (
    <dialog
      className={dialog}
      ref={modal}
      aria-labelledby={title}
      aria-describedby={engine}
      onKeyDown={(event) => {
        // Board shortcuts, including saving a game, stay outside the modal.
        event.stopPropagation();
        if (isSaveKey(event.nativeEvent)) event.preventDefault();
      }}
      onCancel={(event) => {
        event.preventDefault();
        if (!saving) onCancel();
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!saving && overrides && editable.length > 0) onSave(overrides);
        }}
      >
        <header className={heading}>
          <Settings aria-hidden="true" />
          <div>
            <h2 id={title}>Engine settings</h2>
            <p id={engine} title={path}>
              {name}
            </p>
          </div>
          <button
            type="button"
            className={`actionButton ${close}`}
            aria-label="Close settings"
            disabled={saving}
            onClick={onCancel}
          >
            <X aria-hidden="true" />
          </button>
        </header>
        <fieldset className={body} disabled={saving}>
          {performance.length > 0 && (
            <section className={section}>
              <h3>Performance</h3>
              {performance.map(field)}
            </section>
          )}
          {lines && (
            <p className={hint}>
              <b>{lines.name}</b> · {lines.managed}
            </p>
          )}
          {advanced.length > 0 && (
            <details className={section} open={performance.length === 0}>
              <summary>
                Advanced options
                <ChevronDown className={chevron} aria-hidden="true" />
              </summary>
              {advanced.map(field)}
            </details>
          )}
          {remaining.length > 0 && (
            <details className={section} open={editable.length === 0}>
              <summary>
                Read-only options
                <ChevronDown className={chevron} aria-hidden="true" />
              </summary>
              {remaining.map((option) => (
                <div className={row} key={option.name}>
                  <span>{option.name}</span>
                  <small>{option.managed}</small>
                </div>
              ))}
            </details>
          )}
          {options.length === 0 && <p>This engine reports no UCI options.</p>}
        </fieldset>
        <footer>
          {error && <p role="alert">{error}</p>}
          {editable.length > 0 && (
            <p className={hint}>
              {overrides
                ? "Changes apply the next time you start analysis."
                : "Enter whole numbers within the listed ranges."}
            </p>
          )}
          <div className={actions}>
            {editable.length > 0 && (
              <button
                type="button"
                className="actionButton"
                disabled={saving}
                onClick={() =>
                  setDraft(
                    options.map((option) => ({
                      ...option,
                      value: option.initial,
                    })),
                  )
                }
              >
                <RotateCcw aria-hidden="true" />
                Reset to defaults
              </button>
            )}
            <button
              type="button"
              className="actionButton"
              disabled={saving}
              onClick={onCancel}
            >
              {editable.length > 0 ? "Cancel" : "Close"}
            </button>
            {editable.length > 0 && (
              <button
                className={`actionButton ${save}`}
                type="submit"
                disabled={saving || !overrides}
              >
                {saving ? "Saving…" : "Save"}
              </button>
            )}
          </div>
        </footer>
      </form>
    </dialog>
  );
}

function OptionField({
  option,
  performance,
  onChange,
}: {
  option: EngineOption;
  performance: boolean;
  onChange: (value: string) => void;
}) {
  const id = useId();
  const description = useId();
  const { name, kind, value, initial, min, max, choices } = option;
  const memory = performance && name.toLowerCase() === "hash";
  const label = memory ? "Memory (Hash, MB)" : name;
  const limit = sliderMaximum(option, navigator.hardwareConcurrency);
  const control = { id, "aria-describedby": description };
  return (
    <div className={performance ? `${row} ${primary}` : row}>
      <label htmlFor={id}>{label}</label>
      {limit !== null && (
        <div className={slider}>
          <input
            type="range"
            aria-label={`${label} slider`}
            min={min ?? undefined}
            max={limit}
            value={Math.min(Number(value), limit)}
            onChange={(event) => onChange(event.target.value)}
          />
          <small>{number.format(limit)}</small>
        </div>
      )}
      {kind === "spin" && (
        <input
          {...control}
          type="number"
          required
          min={min ?? undefined}
          max={max ?? undefined}
          step={1}
          value={value}
          aria-invalid={invalidNumber(option)}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
      {kind === "check" && (
        <input
          {...control}
          type="checkbox"
          checked={value === "true"}
          onChange={(event) => onChange(String(event.target.checked))}
        />
      )}
      {kind === "combo" && (
        <select
          {...control}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        >
          {choices.map((choice) => (
            <option key={choice}>{choice}</option>
          ))}
        </select>
      )}
      {kind === "string" && (
        <input
          {...control}
          type="text"
          autoComplete="off"
          spellCheck={false}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
      <small id={description}>
        {performance &&
          (memory
            ? "Cache for analysed positions · "
            : "Parallel search workers · ")}
        Default{" "}
        {kind === "check"
          ? initial === "true"
            ? "on"
            : "off"
          : initial || "empty"}
        {min !== null &&
          max !== null &&
          ` · Range ${number.format(min)}–${number.format(max)}`}
      </small>
    </div>
  );
}
