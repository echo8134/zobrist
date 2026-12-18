import {
  Check,
  ChevronDown,
  Cloud,
  Cpu,
  Download,
  FolderInput,
  Globe,
  Gpu,
  HardDrive,
  Info,
  Monitor,
  Plus,
  RefreshCw,
  Settings,
  X,
} from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { MenuEntries } from "../../controls/Menu";
import { ToolbarButton } from "../../controls/ToolbarButton";
import type { DesktopRequest } from "../../generated/DesktopRequest";
import type { EngineOffer } from "../../generated/EngineOffer";
import type { EngineVariant } from "../../generated/EngineVariant";
import type { Response } from "../../generated/Response";
import { ask, errorText } from "../../ipc";
import { EngineSettings } from "./EngineSettings";
import styles from "./EnginesPage.module.css";
import leelaMark from "./leela.svg";
import stockfishMark from "./stockfish.svg";

const {
  panel,
  card,
  banner,
  description,
  name: projectName,
  actions,
  build: buildLabel,
  choice: buildChoice,
  size,
  installed: installedLabel,
  download: downloadButton,
  requirement,
  about,
  heading,
  platform,
  cards,
  check: checkButton,
  status: statusMessage,
  cloud,
  mark,
  progress,
  engines,
  engine,
  toolbar,
  install,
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
  offers?: EngineOffer[] | undefined;
  retry?: EngineOffer["engine"] | undefined;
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
  if (!inventory.pending) show({ ...inventory, pending: "Start" });
  return () => {
    if (--starting === 0 && inventory.pending === "Start")
      show({ ...inventory, pending: undefined });
  };
}

async function change(choice: Choice) {
  if (inventory.pending) return;
  let { entries, offers, error } = inventory;
  let retry: Inventory["retry"];
  show({ entries, offers, pending: choice, error: "" });
  try {
    let action: Action;
    if (typeof choice === "string") {
      const { path } = await ask({ type: "PickEnginePath" });
      if (path === null) return;
      action = { type: choice, path };
    } else {
      action = choice;
    }
    ({ entries, offers } = await ask({ type: "EngineInventory", action }));
    error = "";
    return entries;
  } catch (reason) {
    if (typeof choice === "object" && choice.type === "Download")
      retry = choice.engine;
    error = errorText(reason);
    return undefined;
  } finally {
    show({
      entries,
      offers,
      pending: starting ? "Start" : undefined,
      error,
      retry,
    });
  }
}

export function readEngines() {
  return change({ type: "List" });
}

export function useEngineSettings(load = false) {
  const state = useSyncExternalStore(
    subscribe,
    () => inventory,
    () => inventory,
  );
  const { entries, pending, error } = state;
  useEffect(() => {
    if (load && !entries && !error) void readEngines();
  }, [load, entries, error]);
  const busy = pending !== undefined || (!entries && !error);
  // A download must keep its cancel action and serialize edits, but analysis
  // can still start with an engine that is already registered.
  const startBlocked =
    busy &&
    !(
      entries?.length &&
      typeof pending === "object" &&
      pending.type === "Download"
    );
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
  return {
    state,
    entries,
    pending,
    error,
    busy,
    startBlocked,
    reading,
    editing,
    inspect,
    dialog,
  };
}

export function EngineTools({
  running,
  toggle,
}: {
  running: boolean;
  toggle: (() => void) | undefined;
}) {
  const { entries, pending, error, busy, startBlocked, inspect, dialog } =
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
      run={
        !running && pending !== undefined && startBlocked ? undefined : toggle
      }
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

const variants = {
  Universal: "CPU · Universal",
  Dnnl: "CPU · DNNL",
  Cuda12: "GPU · CUDA 12",
};

function DownloadProgress({ bytes }: { bytes: number }) {
  const [received, setReceived] = useState(0);
  const [stopping, setStopping] = useState(false);
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const answer = await ask({ type: "PollEngineDownload" });
        if (active) setReceived(answer.received);
      } catch {
        // The installation request reports failures.
      }
      if (active) timer = setTimeout(poll, 300);
    }
    void poll();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, []);
  const cancel = async () => {
    setStopping(true);
    try {
      const result = await ask({ type: "CancelEngineDownload" });
      if (!result.abandoned) setStopping(false);
    } catch {
      setStopping(false);
    }
  };
  return (
    <div role="status" className={progress}>
      <span>
        {received >= bytes
          ? "Checking files and UCI…"
          : stopping
            ? "Cancelling…"
            : `Downloading ${Math.floor((received / bytes) * 100)}%`}
      </span>
      <progress aria-label="Download" value={received} max={bytes} />
      {received < bytes && (
        <button
          type="button"
          disabled={stopping}
          onClick={cancel}
          aria-label="Cancel download"
          title="Cancel download"
        >
          <X aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

function EngineCard({
  project,
  state,
  busy,
}: {
  project: EngineOffer;
  state: Inventory;
  busy: boolean;
}) {
  const { engine, name, version, builds, installed, source } = project;
  const { pending, retry } = state;
  const [choice, setChoice] = useState<EngineVariant>();
  const dialog = useRef<HTMLDialogElement>(null);
  const stockfish = engine === "Stockfish";
  const download =
    typeof pending === "object" &&
    pending.type === "Download" &&
    pending.engine === engine
      ? pending
      : undefined;
  const selected = download?.variant ?? installed?.variant ?? choice;
  const build = builds.find((item) => item.variant === selected) ?? builds[0];
  const cuda = build?.variant === "Cuda12";
  const action =
    retry === engine ? "Retry" : installed?.update ? "Update" : "Install";
  const icon = stockfish ? stockfishMark : leelaMark;
  const Hardware = cuda ? Gpu : Cpu;
  return (
    <article className={card} data-engine={engine} aria-label={name}>
      <div className={banner}>
        <img src={icon} width="132" height="96" alt="" />
        <button
          type="button"
          title={`About ${name}`}
          aria-label={`About ${name}`}
          aria-haspopup="dialog"
          onClick={() => dialog.current?.showModal()}
        >
          <Info aria-hidden="true" />
        </button>
      </div>
      <div className={description}>
        <div className={projectName}>
          <h3>
            {name}
            {!stockfish && <span> (Lc0)</span>}
          </h3>
          <span>{version}</span>
          {stockfish && build && <small>Recommended</small>}
        </div>
        <p>
          {stockfish
            ? "Review your games and check tactics on the CPU. No dedicated graphics card needed."
            : "Explore positions with neural search on your GPU or CPU. The required network is included."}
        </p>
      </div>
      <div className={actions}>
        {!build ? (
          <span>No package for {project.platform}. Use Add engine…</span>
        ) : download ? (
          <DownloadProgress bytes={build.bytes} />
        ) : (
          <>
            <div className={buildLabel}>
              <Hardware aria-hidden="true" />
              {builds.length > 1 && !installed ? (
                <label className={buildChoice}>
                  {variants[build.variant]} <ChevronDown aria-hidden="true" />
                  <select
                    disabled={busy}
                    aria-label={`${name} build`}
                    value={build.variant}
                    onChange={(event) =>
                      setChoice(
                        builds.find(
                          (item) => item.variant === event.target.value,
                        )?.variant,
                      )
                    }
                  >
                    {builds.map((item) => (
                      <option key={item.variant} value={item.variant}>
                        {variants[item.variant]}
                        {item.variant === "Cuda12" ? " · NVIDIA RTX" : ""}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                variants[build.variant]
              )}
              {(!installed || installed.update) && (
                <span className={size}>
                  {Number((build.bytes / 1e6).toFixed(1))} MB
                </span>
              )}
            </div>
            {installed && !installed.update ? (
              <span className={installedLabel}>
                <Check aria-hidden="true" />
                Installed
              </span>
            ) : (
              <button
                type="button"
                className={downloadButton}
                disabled={busy}
                aria-label={`${action} ${name}`}
                onClick={() =>
                  change({ type: "Download", engine, variant: build.variant })
                }
              >
                <Download aria-hidden="true" />
                {action}
              </button>
            )}
          </>
        )}
      </div>
      {cuda && !installed && !download && (
        <p className={requirement}>
          Requires a compatible NVIDIA GPU and CUDA 12 driver.
        </p>
      )}
      <dialog ref={dialog} className={about} aria-label={`About ${name}`}>
        <form method="dialog">
          <div className={projectName}>
            <h3>
              {name} {version}
            </h3>
            <button type="submit" aria-label="Close">
              <X aria-hidden="true" />
            </button>
          </div>
          <p>
            {stockfish
              ? "The universal build selects CPU instructions at startup. Zobrist selects the package for your operating system and processor."
              : "The CPU build uses oneDNN. Choose CUDA 12 only for a compatible NVIDIA GPU. Both Windows packages include the neural network and runtime libraries."}
          </p>
          <p>
            Downloads come directly from the project. Zobrist checks the package
            and its files with SHA-256, then tests the UCI connection before
            adding the engine.
          </p>
          <span>GPL v3 · {source.replace("https://", "")}</span>
        </form>
      </dialog>
    </article>
  );
}

function EngineCatalog({ state, busy }: { state: Inventory; busy: boolean }) {
  const { offers } = state;
  if (!offers?.length) return null;
  return (
    <section aria-label="Public engines">
      <div className={heading}>
        <h2>
          <Globe aria-hidden="true" />
          Public engines
        </h2>
        <span className={size}>Open source · Runs locally</span>
        <span className={platform}>
          <Monitor aria-hidden="true" />
          {offers[0]?.platform}
        </span>
      </div>
      <div className={cards}>
        {offers.map((project) => (
          <EngineCard
            key={project.engine}
            project={project}
            state={state}
            busy={busy}
          />
        ))}
      </div>
    </section>
  );
}

function Updates({ offers, busy }: { offers: EngineOffer[]; busy: boolean }) {
  const [status, setStatus] = useState<string | null>("");
  const checking = status === null;
  const updates = offers.filter((offer) => offer.installed?.update);
  const check = async () => {
    setStatus(null);
    try {
      const { releases } = await ask({ type: "CheckEngineUpdates" });
      const messages = releases.flatMap(({ engine, latest }) => {
        const project = offers.find((item) => item.engine === engine);
        if (!project) return [];
        if ("Err" in latest)
          return [`Could not check ${project.name}. Retry when online.`];
        if (latest.Ok !== project.version)
          return [
            `${project.name} ${latest.Ok} is listed upstream. Only reviewed builds are available here.`,
          ];
        return [];
      });
      setStatus(
        messages.join(" ") || "The catalog matches the latest stable releases.",
      );
    } catch (reason) {
      setStatus(errorText(reason));
    }
  };
  const updateAll = async () => {
    for (const offer of updates) {
      if (
        offer.installed &&
        !(await change({
          type: "Download",
          engine: offer.engine,
          variant: offer.installed.variant,
        }))
      )
        break;
    }
  };
  return (
    <>
      <div className={heading}>
        <h2>
          <HardDrive aria-hidden="true" />
          Local engines
        </h2>
        {offers.some((item) => item.builds.length > 0) && (
          <button
            className={checkButton}
            type="button"
            disabled={busy || checking}
            onClick={check}
          >
            <RefreshCw aria-hidden="true" />
            {checking ? "Checking…" : "Check for updates"}
          </button>
        )}
        {updates.length > 1 && (
          <button type="button" disabled={busy || checking} onClick={updateAll}>
            Update all
          </button>
        )}
      </div>
      {status && (
        <p className={statusMessage} role="status">
          {status}
        </p>
      )}
    </>
  );
}

export function EnginesPage() {
  const {
    state,
    entries,
    pending,
    error,
    busy,
    reading,
    editing,
    inspect,
    dialog,
  } = useEngineSettings(true);
  const testing =
    typeof pending === "object" && pending.type === "Test"
      ? pending.path
      : undefined;
  return (
    <section className={panel} aria-label="Engines">
      <EngineSetup busy={busy} />
      <EngineCatalog state={state} busy={busy} />
      <Updates offers={state.offers ?? []} busy={busy} />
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
          <p>No local engines yet</p>
          <span>
            Install an engine above or add a UCI program from your computer.
          </span>
        </div>
      )}
      {entries && entries.length > 0 && (
        <ul className={engines}>
          {entries.map(({ name, path, installed, test }, index) => {
            const project = state.offers?.find(
              (item) => item.installed?.path === path,
            );
            return (
              <li key={path}>
                {project && (
                  <img
                    className={mark}
                    src={
                      project.engine === "Stockfish" ? stockfishMark : leelaMark
                    }
                    width="38"
                    height="32"
                    alt=""
                  />
                )}
                <div className={engine} title={path} id={`engine-${index}`}>
                  <strong>
                    {project
                      ? `${project.name} ${project.installed?.version}`
                      : name}
                  </strong>
                  <small>
                    {project?.installed
                      ? variants[project.installed.variant]
                      : installed
                        ? "Installed"
                        : "Linked"}
                  </small>
                  {!project && (
                    <span>
                      <bdi>{path}</bdi>
                    </span>
                  )}
                  {reading === path && (
                    <div role="status">Reading settings…</div>
                  )}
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
                  aria-label={`Settings for ${project?.name ?? name}`}
                  title={`Settings for ${project?.name ?? name}`}
                  aria-haspopup="dialog"
                  aria-describedby={`engine-${index}`}
                  disabled={busy && reading !== path}
                  aria-disabled={busy}
                  onClick={() => inspect(path, project?.name)}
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
            );
          })}
        </ul>
      )}
      {entries && entries.length > 0 && (
        <div className={notes}>
          <div>
            Test checks the UCI connection. Remove leaves the program on disk.
          </div>
        </div>
      )}
      <section className={cloud} aria-label="Cloud engines">
        <div className={heading}>
          <h2>
            <Cloud aria-hidden="true" />
            Cloud engines
          </h2>
          <small>Planned</small>
        </div>
        <p>Run engine analysis on a remote server.</p>
      </section>
      {dialog}
    </section>
  );
}
