import { Check, Cpu, FolderInput, Plus, Settings, X } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import type { MenuEntries } from "../../controls/Menu";
import { ToolbarButton } from "../../controls/ToolbarButton";
import type { DesktopRequest } from "../../generated/DesktopRequest";
import type { Response } from "../../generated/Response";
import { ask, errorText } from "../../ipc";
import { EngineSettings } from "./EngineSettings";
import styles from "./EnginesPage.module.css";

const {
  panel,
  engines,
  engine,
  toolbar,
  install,
  guide,
  empty,
  ready,
  defaultEngine,
  gear,
  remove,
  notes,
} = styles;

type Action = Extract<DesktopRequest, { type: "EngineInventory" }>["action"];
type Entries = Extract<Response, { type: "EngineInventory" }>["entries"];
type Choice = Action | "Register" | "Install";

type Inventory = {
  entries: Entries | undefined;
  pending: Choice | "Start" | undefined;
  error: string;
};

// A test or install can finish while another page is open.
let inventory: Inventory = {
  entries: undefined,
  pending: undefined,
  error: "",
};
const listeners = new Set<() => void>();

function show(next: Inventory) {
  inventory = next;
  for (const notify of listeners) notify();
}

function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}

// Start reads the default asynchronously and returns only the engine's UCI name.
let starting = 0;
export function holdDefaultForStart() {
  starting++;
  show({ ...inventory, pending: "Start" });
  return () => {
    if (--starting === 0) show({ ...inventory, pending: undefined });
  };
}

async function change(choice: Choice) {
  if (inventory.pending) return;
  let { entries, error } = inventory;
  show({ entries, pending: choice, error: "" });
  try {
    let action: Action;
    if (typeof choice === "string") {
      const { path } = await ask({ type: "PickEnginePath" });
      if (path === null) return;
      action = { type: choice, path };
    } else {
      action = choice;
    }
    entries = (await ask({ type: "EngineInventory", action })).entries;
    error = "";
    return entries;
  } catch (reason) {
    error = errorText(reason);
    return undefined;
  } finally {
    show({ entries, pending: undefined, error });
  }
}

export function readEngines() {
  return change({ type: "List" });
}

export function useEngineSettings(load = false) {
  const { entries, pending, error } = useSyncExternalStore(
    subscribe,
    () => inventory,
    () => inventory,
  );
  useEffect(() => {
    if (load && !entries && !error) void readEngines();
  }, [load, entries, error]);
  const busy = pending !== undefined || (!entries && !error);
  const reading =
    typeof pending === "object" && pending.type === "Settings"
      ? pending.path
      : undefined;
  const [editing, setEditing] = useState<Entries[number]>();
  const inspect = async (path: string, name?: string) => {
    const result = await change({ type: "Settings", path });
    const entry = result?.find((entry) => entry.path === path);
    if (entry) setEditing({ ...entry, name: name ?? entry.name });
  };
  const dialog = editing?.settings && (
    <EngineSettings
      name={editing.name}
      path={editing.path}
      options={editing.settings}
      saving={busy}
      error={error}
      onCancel={() => {
        setEditing(undefined);
        show({ ...inventory, error: "" });
      }}
      onSave={async (values) => {
        const result = await change({
          type: "SaveSettings",
          path: editing.path,
          values,
        });
        if (result) setEditing(undefined);
      }}
    />
  );
  return { entries, pending, error, busy, reading, editing, inspect, dialog };
}

export function EngineTools({
  running,
  toggle,
}: {
  running: boolean;
  toggle: (() => void) | undefined;
}) {
  const { entries, pending, error, busy, inspect, dialog } =
    useEngineSettings();
  const label = running ? "Stop engine analysis" : "Start engine analysis";
  const selected = entries?.[0];
  const options: MenuEntries = [
    ...(entries ?? []).map(({ name, path }, index) => ({
      name: entries?.some((entry) => entry.name === name && entry.path !== path)
        ? path
        : name,
      checked: index === 0,
      disabled: busy,
      run: () => {
        if (index !== 0) void change({ type: "SetDefault", path });
      },
    })),
    ...(selected
      ? [
          { separator: "options" },
          {
            name: "Engine settings…",
            disabled: busy,
            run: () => inspect(selected.path),
          },
        ]
      : [
          {
            name: busy ? "Loading engines…" : "No local engines",
            disabled: true,
            run: () => {},
          },
        ]),
    { separator: "engines" },
    { name: "Add engine…", disabled: busy, run: () => change("Register") },
    { name: "Install engine…", disabled: busy, run: () => change("Install") },
  ];
  return (
    <ToolbarButton
      icon={Cpu}
      label={label}
      active={running}
      run={!running && pending !== undefined ? undefined : toggle}
      optionsLabel="Engine options"
      entries={options}
      onOpen={() => {
        if (!entries) void readEngines();
      }}
    >
      {dialog}
      {error && !dialog && (
        <div role="alert">
          {error}
          <button
            type="button"
            aria-label="Dismiss engine error"
            onClick={() => show({ ...inventory, error: "" })}
          >
            <X aria-hidden="true" />
          </button>
        </div>
      )}
    </ToolbarButton>
  );
}

export function EngineSetup({ busy }: { busy: boolean }) {
  return (
    <div className={toolbar}>
      <button
        type="button"
        className={install}
        title="Copy a standalone program into zobrist"
        disabled={busy}
        onClick={() => change("Install")}
      >
        <FolderInput aria-hidden="true" />
        Install engine…
      </button>
      <button
        type="button"
        title="Keep the program in its current folder"
        disabled={busy}
        onClick={() => change("Register")}
      >
        <Plus aria-hidden="true" />
        Add engine…
      </button>
    </div>
  );
}

export function EnginesPage() {
  const { entries, pending, error, busy, reading, editing, inspect, dialog } =
    useEngineSettings(true);
  const testing =
    typeof pending === "object" && pending.type === "Test"
      ? pending.path
      : undefined;
  return (
    <section className={panel} aria-label="Local engines">
      <EngineSetup busy={busy} />
      <div className={guide}>
        <div>
          <b>Install</b> copies a standalone program into zobrist.
        </div>
        <div>
          <b>Add</b> keeps the program in its folder with its supporting files.
        </div>
      </div>
      {error && !editing && (
        <p role="alert">
          {error}{" "}
          {!entries && (
            <button
              type="button"
              className="actionButton"
              disabled={busy}
              onClick={readEngines}
            >
              Retry
            </button>
          )}
        </p>
      )}
      {entries?.length === 0 && (
        <div className={empty}>
          <Cpu aria-hidden="true" />
          <p>No local engines added.</p>
          <span>
            Extract the download and choose the UCI executable for your
            operating system and processor.
          </span>
        </div>
      )}
      {entries && entries.length > 0 && (
        <ul className={engines}>
          {entries.map(({ name, path, installed, test }, index) => (
            <li key={path}>
              <div className={engine} id={`engine-${index}`}>
                <strong>{name}</strong>
                <small>{installed ? "Installed" : "Linked"}</small>
                <span>{path}</span>
                {reading === path && <div role="status">Reading settings…</div>}
                {testing !== path && test?.type === "Ready" && (
                  <div className={ready} role="status">
                    <Check aria-hidden="true" />
                    {["UCI ready", test.name, test.author]
                      .filter(Boolean)
                      .join(" · ")}
                  </div>
                )}
                {testing !== path && test?.type === "Failed" && (
                  <div role="alert">{test.message}</div>
                )}
              </div>
              {index === 0 ? (
                <span className={defaultEngine}>Default</span>
              ) : (
                <button
                  type="button"
                  disabled={busy}
                  aria-describedby={`engine-${index}`}
                  onClick={() => change({ type: "SetDefault", path })}
                >
                  Make default
                </button>
              )}
              <button
                type="button"
                disabled={busy}
                aria-describedby={`engine-${index}`}
                onClick={() => change({ type: "Test", path })}
              >
                {testing === path ? "Testing…" : "Test"}
              </button>
              <button
                type="button"
                className={gear}
                aria-label={`Settings for ${name}`}
                title={`Settings for ${name}`}
                aria-haspopup="dialog"
                aria-describedby={`engine-${index}`}
                disabled={busy && reading !== path}
                aria-disabled={busy}
                onClick={() => inspect(path)}
              >
                <Settings aria-hidden="true" />
              </button>
              <button
                type="button"
                className={remove}
                disabled={busy}
                aria-describedby={`engine-${index}`}
                onClick={() => change({ type: "Remove", path })}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className={notes}>
        <div>
          Only run engines you trust. Test checks the UCI connection. Settings
          starts the engine to read its options. Opening the engine pane starts
          your default engine.
        </div>
        {entries && entries.length > 0 && (
          <div>Remove forgets the entry and leaves the program on disk.</div>
        )}
      </div>
      {dialog}
    </section>
  );
}
