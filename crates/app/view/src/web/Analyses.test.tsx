import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Analyses, type Editor } from "./Analyses";
import { type Analysis, ApiError, type Client, type Library } from "./api";

const hooks = vi.hoisted(() => ({
  cells: [] as { value: unknown }[],
  next: 0,
  due: [] as (() => void)[],
  changed: false,
}));
vi.mock("react", async (original) => {
  function cell(first: () => unknown) {
    const index = hooks.next++;
    const kept = hooks.cells[index] ?? { value: first() };
    hooks.cells[index] = kept;
    return kept;
  }
  return {
    ...(await original<typeof import("react")>()),
    useCallback: (run: unknown) => run,
    useMemo: (make: () => unknown) => make(),
    useRef: (current: unknown) => cell(() => ({ current })).value,
    useState(initial: unknown) {
      const kept = cell(() =>
        typeof initial === "function" ? initial() : initial,
      );
      const set = (next: unknown) => {
        const value = typeof next === "function" ? next(kept.value) : next;
        if (Object.is(value, kept.value)) return;
        kept.value = value;
        hooks.changed = true;
      };
      return [kept.value, set];
    },
    useEffect(run: () => unknown, dependencies: readonly unknown[]) {
      const kept = cell(() => undefined);
      const last = kept.value as
        | { dependencies: readonly unknown[]; stop: unknown }
        | undefined;
      if (
        last &&
        dependencies.every((value, at) =>
          Object.is(value, last.dependencies[at]),
        )
      )
        return;
      hooks.due.push(() => {
        if (typeof last?.stop === "function") last.stop();
        kept.value = { dependencies, stop: run() };
      });
    },
  };
});

type Part = ReactElement<{
  children?: ReactNode;
  hidden?: boolean;
  name?: string;
  label?: string;
  title?: string;
  value?: string;
  checked?: boolean;
  disabled?: boolean;
  inert?: boolean;
  role?: string;
  ref?: { current: unknown } | ((node: unknown) => void);
  onClick?: (event: object) => void;
  onChange?: (event: object) => void;
  onKeyDown?: (event: object) => void;
  run?: () => void;
  entries?: { name?: string; run?: () => void }[];
  picture?: { place: number[] };
  focused?: boolean;
  panel?: { content: ReactNode };
  "aria-label"?: string;
  "aria-current"?: string | boolean;
  "aria-expanded"?: boolean;
}>;

const saved: Analysis = {
  id: "cup",
  title: "Cup",
  version: 2,
  pgn: "1. e4 e5 2. Nf3 Nc6 *",
};
const analyses = vi.fn<() => Promise<Library>>();
const analysis = vi.fn<(id: string) => Promise<Analysis>>();
const editAnalysis = vi.fn(async (pgn: string, place: number[]) => ({
  pgn,
  picture: { place, fen: "after the move", comment: "" },
}));
const api = { analyses, analysis, editAnalysis } as unknown as Client;
const setTheme = vi.fn();
const confirm = vi.fn<() => boolean>();
const onPending = () => {};
const keys = new Set<(event: object) => void>();
const documentKeys = new Set<(event: object) => void>();

let page: ReactNode;
let editor: Editor | undefined;
let focus: string | undefined;

function edit(next?: Editor) {
  editor = next;
  hooks.changed = true;
}

function parts(node: ReactNode, behind = false): Part[] {
  if (Array.isArray(node)) return node.flatMap((item) => parts(item, behind));
  if (!isValidElement<Part["props"]>(node)) return [];
  if (node.props.hidden && !behind) return [];
  return [node, ...parts(node.props.children, behind)];
}

function text(node: ReactNode): string {
  if (Array.isArray(node)) return node.map(text).join("");
  if (typeof node === "string" || typeof node === "number") return `${node}`;
  return isValidElement<Part["props"]>(node) ? text(node.props.children) : "";
}

const nameOf = ({ props }: Part) =>
  props["aria-label"] ?? props.name ?? props.label ?? text(props.children);

const buttons = (node: ReactNode) =>
  parts(node).filter(({ props }) => props.onClick || props.run);

function draw() {
  for (let drawings = 0; drawings < 20; drawings++) {
    hooks.changed = false;
    hooks.next = 0;
    page = Analyses({
      api,
      editor,
      edit,
      shown: true,
      onPending,
      cloud: (_, shown) => (shown ? "Cloud listens" : "Cloud rests"),
      account: <button type="submit">Sign out</button>,
      theme: "System",
      setTheme,
    });
    for (const { props } of parts(page)) {
      const { ref, children } = props;
      if (!ref || typeof ref === "function") continue;
      const [first] = buttons(children);
      ref.current = {
        querySelector: () => ({
          focus: () => {
            focus = first && nameOf(first);
          },
          select: () => {},
        }),
      };
    }
    for (const run of hooks.due.splice(0)) run();
    if (!hooks.changed) return;
  }
  throw new Error("The view never comes to rest.");
}

/** Lets the answers arrive. An opened game asks for its board after its own answer. */
async function settle() {
  for (let answer = 0; answer < 3; answer++) {
    draw();
    await new Promise((done) => setTimeout(done));
  }
  draw();
}

const named = (name: string) =>
  buttons(page).filter((part) => nameOf(part) === name);

async function press(name: string) {
  const found = named(name);
  expect(found, `buttons named ${name}`).toHaveLength(1);
  const props = found[0]?.props;
  expect(props?.disabled ?? false).toBe(false);
  if (props?.onClick) props.onClick({});
  else props?.run?.();
  await settle();
}

async function choose(menu: string, command: string) {
  await press(menu);
  const list = parts(page).find(
    ({ props }) => props.entries && props.name === menu,
  );
  list?.props.entries?.find(({ name }) => name === command)?.run?.();
  await settle();
}

const headings = () =>
  parts(page)
    .filter(({ type }) => type === "h2")
    .map(text);
const alerts = () =>
  parts(page)
    .filter(({ props }) => props.role === "alert")
    .map(text);
const workspace = (behind = false) =>
  parts(page, behind).find(({ props }) => props.picture)?.props;

function pressKey(key: string) {
  const event = { key, preventDefault: vi.fn(), stopPropagation: vi.fn() };
  for (const listeners of [keys, documentKeys]) {
    if (event.stopPropagation.mock.calls.length) break;
    for (const hear of [...listeners]) hear(event);
  }
  return event;
}

function openWindow(innerWidth: number) {
  vi.stubGlobal("window", {
    innerWidth,
    confirm,
    addEventListener: (_: string, hear: (event: object) => void) =>
      keys.add(hear),
    removeEventListener: (_: string, hear: (event: object) => void) =>
      keys.delete(hear),
    matchMedia: () => ({
      matches: innerWidth > 960,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
  });
}

beforeEach(() => {
  hooks.cells.length = 0;
  hooks.due.length = 0;
  keys.clear();
  documentKeys.clear();
  focus = undefined;
  editor = { title: "", pgn: "*" };
  analyses.mockReset().mockResolvedValue({ items: [saved] });
  analysis.mockReset().mockResolvedValue(saved);
  editAnalysis.mockClear();
  setTheme.mockClear();
  confirm.mockReset().mockReturnValue(true);
  openWindow(1280);
  vi.stubGlobal("document", {
    addEventListener: (_: string, hear: (event: object) => void) =>
      documentKeys.add(hear),
    removeEventListener: (_: string, hear: (event: object) => void) =>
      documentKeys.delete(hear),
  });
});

afterEach(() => vi.unstubAllGlobals());

test("collapsing the sidebar names its icons and keeps the open page", async () => {
  await settle();
  await press("Settings");
  const entry = () => named("Settings")[0]?.props;
  expect(entry()?.title).toBeUndefined();
  await press("Collapse the icon bar");
  expect(entry()?.title).toBe("Settings");
  expect(entry()?.["aria-current"]).toBe("page");
  expect(headings()).toEqual(["Settings"]);
  await press("Open the icon bar");
  expect(entry()?.title).toBeUndefined();
});

test("My analyses refreshes its list and opens a saved analysis on the board", async () => {
  await settle();
  await press("My analyses");
  await press("Refresh analyses");
  expect(analyses).toHaveBeenCalledTimes(2);
  await press("Cup v2");
  expect(analysis.mock.calls[0]?.[0]).toBe("cup");
  expect(headings()).toEqual([]);
  expect(editor).toEqual({ current: saved, title: "Cup", pgn: saved.pgn });
  expect(workspace()?.focused).toBe(true);
});

test("a saved analysis that cannot open says so in the list and leaves the draft alone", async () => {
  const draft = { title: "Mine", pgn: "1. d4 *" };
  editor = draft;
  analysis.mockRejectedValue(new ApiError(404, "Analysis not found"));
  await settle();
  await press("My analyses");
  await press("Cup v2");
  expect(headings()).toEqual(["My analyses"]);
  expect(alerts()).toEqual(["Analysis not found"]);
  expect(editor).toBe(draft);
});

test("visiting every page keeps the draft mounted, takes its keys away and sends nothing", async () => {
  const draft: Editor = {
    current: saved,
    title: "Cup, revised",
    pgn: "1. e4 e5 2. Nf3 (2. d4) 2... Nc6 *",
    place: [0, 0, 0],
    pendingComment: "Try d4",
  };
  editor = draft;
  await settle();
  await choose("View", "Cloud");
  expect(workspace()?.panel?.content).toBe("Cloud listens");
  editAnalysis.mockClear();
  for (const name of ["My analyses", "User", "Settings"]) {
    await press(name);
    expect(headings()).toEqual([name]);
    expect(workspace()).toBeUndefined();
    const behind = workspace(true);
    expect(behind?.picture?.place).toEqual([0, 0, 0]);
    expect(behind?.focused).toBe(false);
    expect(behind?.panel?.content).toBe("Cloud rests");
  }
  await press("Collapse the icon bar");
  await press("Cup, revised");
  expect(headings()).toEqual([]);
  expect(workspace()?.picture?.place).toEqual([0, 0, 0]);
  expect(workspace()?.focused).toBe(true);
  expect(editor).toBe(draft);
  expect(editAnalysis).not.toHaveBeenCalled();
});

const berlin: Analysis = {
  id: "berlin",
  title: "Cup final, Berlin",
  version: 2,
  pgn: "1. e4 e5 2. Nf3 Nc6 3. Bb5 Nf6 *",
};
const london: Analysis = {
  id: "london",
  title: "Cup final, London",
  version: 5,
  pgn: "1. d4 d5 2. Bf4 *",
};

const searchField = () =>
  parts(page).find(
    ({ type, props }) =>
      type === "input" && props["aria-label"] === "Search analyses",
  )?.props;
const rows = () =>
  buttons(page)
    .map(nameOf)
    .filter((name) => / v\d+$/.test(name));
const notices = () =>
  parts(page)
    .filter(({ type }) => type === "p")
    .map(text);

async function searchFor(value: string) {
  expect(searchField()).toBeDefined();
  searchField()?.onChange?.({ target: { value } });
  await settle();
}

test("searching My analyses finds part of a title without asking the service", async () => {
  analyses.mockResolvedValue({ items: [berlin, saved, london] });
  editor = { current: london, title: london.title, pgn: london.pgn };
  await settle();
  await press("My analyses");
  await press("Search analyses");
  analyses.mockClear();
  editAnalysis.mockClear();
  await searchFor("  CUP Final ");
  expect(rows()).toEqual(["Cup final, Berlin v2", "Cup final, London v5"]);
  await searchFor("  LonDON ");
  expect(rows()).toEqual(["Cup final, London v5"]);
  expect(named("Cup final, London v5")[0]?.props["aria-current"]).toBe(true);
  expect(workspace(true)?.focused).toBe(false);
  await searchFor("");
  expect(rows()).toEqual([
    "Cup final, Berlin v2",
    "Cup v2",
    "Cup final, London v5",
  ]);
  expect(analyses).not.toHaveBeenCalled();
  expect(analysis).not.toHaveBeenCalled();
  expect(editAnalysis).not.toHaveBeenCalled();
});

test("Escape clears the analysis search and returns to its button", async () => {
  analyses.mockResolvedValue({ items: [saved, london] });
  await settle();
  await press("My analyses");
  const expanded = () => named("Search analyses")[0]?.props["aria-expanded"];
  expect(expanded()).toBe(false);
  await press("Search analyses");
  expect(expanded()).toBe(true);
  await searchFor("london");
  const step = { key: "ArrowLeft", preventDefault: vi.fn() };
  searchField()?.onKeyDown?.(step);
  await settle();
  expect(step.preventDefault).not.toHaveBeenCalled();
  expect(rows()).toEqual(["Cup final, London v5"]);
  const escapeKey = { key: "Escape", preventDefault: vi.fn() };
  searchField()?.onKeyDown?.(escapeKey);
  expect(focus).toBe("Search analyses");
  await settle();
  expect(escapeKey.preventDefault).toHaveBeenCalledOnce();
  expect(expanded()).toBe(false);
  expect(searchField()).toBeUndefined();
  expect(rows()).toEqual(["Cup v2", "Cup final, London v5"]);
});

test("a search tells an empty library from no matches and survives a refresh", async () => {
  analyses.mockResolvedValue({ items: [] });
  await settle();
  await press("My analyses");
  await press("Search analyses");
  await searchFor("final");
  expect(notices()).toEqual(["No saved analyses."]);
  analyses.mockResolvedValue({ items: [saved] });
  await press("Refresh analyses");
  expect(rows()).toEqual([]);
  expect(notices()).toEqual(["No matching analyses."]);
  analyses.mockResolvedValue({ items: [saved, london] });
  await press("Refresh analyses");
  expect(rows()).toEqual(["Cup final, London v5"]);
  expect(notices()).toEqual([]);
  analyses.mockRejectedValue(new ApiError(503, "Analyses are unavailable"));
  await press("Refresh analyses");
  expect(alerts()).toEqual(["Analyses are unavailable"]);
  expect(rows()).toEqual(["Cup final, London v5"]);
  await searchFor("");
  expect(alerts()).toEqual(["Analyses are unavailable"]);
  expect(rows()).toEqual(["Cup v2", "Cup final, London v5"]);
});

test("a search result replaces a changed draft only after the player agrees", async () => {
  const draft: Editor = {
    current: saved,
    title: "Cup, revised",
    pgn: "1. e4 e5 2. Nf3 (2. d4) 2... Nc6 *",
    place: [0, 0, 0],
    pendingComment: "Try d4",
  };
  editor = draft;
  analyses.mockResolvedValue({ items: [saved, london] });
  analysis.mockResolvedValue(london);
  confirm.mockReturnValue(false);
  await settle();
  await press("My analyses");
  await press("Search analyses");
  await searchFor("london");
  await press("Cup final, London v5");
  expect(confirm).toHaveBeenCalledOnce();
  expect(analysis).not.toHaveBeenCalled();
  expect(editor).toBe(draft);
  expect(workspace(true)?.picture?.place).toEqual([0, 0, 0]);
  expect(headings()).toEqual(["My analyses"]);
  expect(rows()).toEqual(["Cup final, London v5"]);
  confirm.mockReturnValue(true);
  await press("Cup final, London v5");
  expect(analysis.mock.calls[0]?.[0]).toBe("london");
  expect(headings()).toEqual([]);
  expect(editor).toEqual({
    current: london,
    title: "Cup final, London",
    pgn: "1. d4 d5 2. Bf4 *",
  });
  expect(workspace()?.picture?.place).toEqual([]);
  expect(workspace()?.focused).toBe(true);
});

test("User holds the account controls and Settings switches the theme", async () => {
  await settle();
  const signOut = () =>
    parts(page).filter((part) => nameOf(part) === "Sign out");
  expect(signOut()).toHaveLength(0);
  await press("User");
  expect(signOut()).not.toHaveLength(0);
  await press("Settings");
  const choices = parts(page).filter(({ type }) => type === "input");
  expect(choices.map(({ props }) => [props.value, props.checked])).toEqual([
    ["System", true],
    ["Light", false],
    ["Dark", false],
  ]);
  choices[2]?.props.onChange?.({});
  expect(setTheme.mock.calls).toEqual([["Dark"]]);
});

test("Databases and the View menu still reach the saved analyses", async () => {
  await settle();
  await press("Databases");
  expect(headings()).toEqual(["My analyses"]);
  await press("New game");
  expect(headings()).toEqual([]);
  await choose("View", "My analyses");
  expect(headings()).toEqual(["My analyses"]);
});

test("a new analysis leaves the page only after the player gives up the draft", async () => {
  const draft = { title: "Mine", pgn: "1. d4 *" };
  editor = draft;
  confirm.mockReturnValue(false);
  await settle();
  await press("Settings");
  await press("New analysis");
  expect(headings()).toEqual(["Settings"]);
  expect(editor).toBe(draft);
  confirm.mockReturnValue(true);
  await press("New analysis");
  expect(headings()).toEqual([]);
  expect(editor).toEqual({ title: "", pgn: "*" });
});

test("navigation over the board keeps move keys from Cloud without ending its search", async () => {
  openWindow(820);
  const cloud = vi.fn();
  document.addEventListener("keydown", cloud, true);
  await settle();
  await choose("View", "Cloud");
  await press("Open the icon bar");
  expect(workspace()?.panel?.content).toBe("Cloud listens");
  for (const key of ["Home", "ArrowLeft", "ArrowRight", "End"]) pressKey(key);
  expect(cloud).not.toHaveBeenCalled();
  const tab = pressKey("Tab");
  expect(cloud).toHaveBeenCalledExactlyOnceWith(tab);
  expect(tab.preventDefault).not.toHaveBeenCalled();
  pressKey("Escape");
  await settle();
  expect(named("Close navigation")).toHaveLength(0);
  expect(workspace()?.panel?.content).toBe("Cloud listens");
  const step = pressKey("ArrowLeft");
  expect(cloud).toHaveBeenCalledTimes(2);
  expect(cloud).toHaveBeenLastCalledWith(step);
});

test("on a phone the navigation closes on a choice, a press beside it or Escape", async () => {
  openWindow(390);
  await settle();
  const open = () => named("Close navigation").length === 1;
  const inert = () =>
    parts(page)
      .filter(({ props }) => props.inert)
      .map(nameOf);
  expect(open()).toBe(false);
  await press("Open the icon bar");
  expect(open()).toBe(true);
  expect(focus).toBe("My analyses");
  expect(workspace()?.focused).toBe(false);
  expect(inert()).toEqual(["Analysis"]);
  await press("User");
  expect(open()).toBe(false);
  expect(headings()).toEqual(["User"]);
  expect(inert()).toEqual([]);
  await press("Open the icon bar");
  expect(inert()).toEqual(["User"]);
  await press("Close navigation");
  await press("New game");
  await press("Open the icon bar");
  await press("Close navigation");
  expect(open()).toBe(false);
  await press("Open the icon bar");
  focus = undefined;
  const escapeKey = {
    key: "Escape",
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  };
  for (const hear of [...keys]) hear(escapeKey);
  expect(focus).toMatch(/the icon bar$/);
  await settle();
  expect(open()).toBe(false);
  expect(escapeKey.stopPropagation).toHaveBeenCalledOnce();
  expect(workspace()?.focused).toBe(true);
  expect(keys.size).toBe(0);
  edit();
  await press("Open the icon bar");
  expect(inert()).toEqual([expect.stringContaining("Open a saved analysis")]);
});
