import { Bot } from "lucide-react";
import {
  Children,
  type EffectCallback,
  isValidElement,
  type ReactNode,
} from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { prerender } from "react-dom/static";
import { afterEach, expect, test, vi } from "vitest";
import { BoardSettingsProvider } from "../board/BoardSettings";
import { components } from "../components/list";
import type { FileCollection } from "../generated/FileCollection";
import { IconBar, pageEntry } from "./IconBar";
import { PageArea } from "./PageArea";
import { startTheme, ThemeSettings } from "./Theme";

const ask = vi.hoisted(() =>
  vi.fn(async ({ type }: { type: string }): Promise<unknown> => {
    if (type === "Version") return { version: "1.2.3" };
    if (type === "GetBoardAppearance")
      return {
        appearance: {
          pieceSet: "merida",
          boardPalette: "ocean",
          showCoordinates: true,
          pieceSize: 100,
        },
      };
    return {};
  }),
);
vi.mock("../ipc", () => ({ ask, errorText: String }));
const effects = vi.hoisted(() => [] as EffectCallback[]);
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useSyncExternalStore: (_: unknown, current: () => unknown) => current(),
  useEffect: (run: EffectCallback) => effects.push(run),
}));
afterEach(() => {
  vi.unstubAllGlobals();
});

function libraryPages() {
  const app = {
    openDocument: vi.fn(),
    closeDocument: vi.fn(),
    renameDocument: vi.fn(),
    followSelection: vi.fn(),
    showPage: vi.fn(),
    openOnBoard: vi.fn(),
    tell: vi.fn(),
  };
  return components.flatMap((component) =>
    component.name === "Files" || component.name === "Databases"
      ? [{ component, app }]
      : [],
  );
}

test("a split document opens games in its own pane even when the file is open twice", () => {
  const files = libraryPages().find(
    ({ component }) => component.name === "Files",
  );
  if (!files) throw new Error("Missing Files page");
  const change = vi.fn();
  renderToStaticMarkup(
    <PageArea
      page="Files"
      documentPath="/league.pgn"
      tabKey={{ document: "copy" }}
      column={3}
      active
      tabs={[]}
      change={change}
      pages={[
        {
          ...files,
          component: {
            ...files.component,
            page: {
              ...files.component.page,
              view: ({ app }) => {
                app.openOnBoard({ game: 42, picture: {} as never });
                return null;
              },
            },
          },
        },
      ]}
    />,
  );
  expect(change).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "openTab",
      game: 42,
      fromDocument: "/league.pgn",
      target: { document: "copy" },
    }),
  );
});

test("only the focused PGN pane supplies the board's save target", () => {
  const files = libraryPages().find(
    ({ component }) => component.name === "Files",
  );
  if (!files) throw new Error("Missing Files page");
  const render = (focused: boolean) =>
    renderToStaticMarkup(
      <PageArea
        page="Files"
        documentPath="/league.pgn"
        column={1}
        active
        onActivate={focused ? undefined : vi.fn()}
        tabs={[]}
        change={vi.fn()}
        pages={[
          {
            ...files,
            component: {
              ...files.component,
              page: {
                ...files.component.page,
                view: ({ active }) => (
                  <span>{active ? "Save here" : "Other pane"}</span>
                ),
              },
            },
          },
        ]}
      />,
    );
  expect(render(false)).toContain("Other pane");
  expect(render(true)).toContain("Save here");
});

test("Files waits for the first PGN list even when the database list is empty", async () => {
  const pages = libraryPages();
  const render = () =>
    renderToStaticMarkup(
      <PageArea page="Home" tabs={[]} change={vi.fn()} pages={pages} />,
    );
  let finish = (_: FileCollection) => {};
  const pending = new Promise<FileCollection>((resolve) => {
    finish = resolve;
  });
  ask.mockImplementation(async ({ type }) => {
    if (type === "ListDatabases") return { entries: [] };
    if (type === "LibraryCards") return { cards: {}, tags: [] };
    if (type === "LichessStudyAccount") return { name: null, pending: false };
    if (type === "GetFileCollection") return { collection: await pending };
    throw new Error(type);
  });
  render();
  for (const effect of effects) effect();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(ask).toHaveBeenCalledWith({ type: "LibraryCards" });
  expect(ask).toHaveBeenCalledWith({ type: "GetFileCollection" });
  expect(render()).not.toContain("Open a file to get started");
  finish({
    type: "Ready",
    entries: [{ kind: "File", name: "League.pgn", path: "/League.pgn" }],
  });
  await vi.waitFor(() => expect(render()).toContain("League.pgn"));
  expect(render()).toContain('aria-label="Open library folder"');
});

test("Opening repertoire lists assigned databases by color and uses their saved names", async () => {
  const pages = libraryPages();
  const render = () =>
    renderToStaticMarkup(
      <PageArea
        page="Opening repertoire"
        tabs={[]}
        change={vi.fn()}
        pages={pages}
      />,
    );
  const load = async (cards: object) => {
    ask.mockImplementation(async ({ type }) => {
      if (type === "ListDatabases") {
        return {
          entries: ["Club", "London", "French"].map((name) => ({
            path: `/${name}`,
            name: `${name}.zobrist`,
          })),
        };
      }
      if (type === "LibraryCards")
        return {
          cards,
          tags: [
            {
              name: "Blitz",
              showInMyGames: true,
              collections: ["/London", "/Club"],
            },
          ],
        };
      throw new Error(type);
    });
    effects.length = 0;
    render();
    for (const effect of effects) effect();
    await new Promise((resolve) => setTimeout(resolve, 0));
    return render();
  };
  expect(await load({})).toContain("Use as");
  expect(await load({ "/London": { role: "WhiteRepertoire" } })).toContain(
    "Use as → Black repertoire",
  );
  const page = await load({
    "/Club": { role: "MyGames" },
    "/London": { role: "WhiteRepertoire", title: "Queen pawn" },
    "/French": { role: "BlackRepertoire" },
  });
  expect(page).toMatch(
    /White repertoire.*Queen pawn.*Black repertoire.*French/,
  );
  expect(page).not.toContain("Club");
  expect(page).toContain("Blitz");
  expect(page).not.toContain("Manage Queen pawn");
  expect(page).not.toContain("Coming soon");
});

function iconBarCommands() {
  return {
    onChoose: vi.fn(),
    onOpen: vi.fn(),
    onDrag: vi.fn(),
    onDrop: vi.fn(),
    onCancelDrag: vi.fn(),
  };
}

test("Assistant stands directly above User in both sidebar sizes", () => {
  for (const open of [true, false]) {
    const bar = renderToStaticMarkup(
      <IconBar open={open} currentPage="Assistant" {...iconBarCommands()} />,
    );
    const labels = [...bar.matchAll(/<button[^>]* aria-label="([^"]+)"/g)];
    expect(labels.map((match) => match[1])).toEqual([
      "Files",
      "Events",
      "Engines",
      "Opening repertoire",
      "My games",
      "Tactics",
      "Assistant",
      "User",
      "Settings",
    ]);
    expect(bar).toContain(
      open
        ? 'aria-label="Assistant" aria-current="page"'
        : 'aria-label="Assistant" title="Assistant" aria-current="page"',
    );
  }
});

test("the Assistant entry opens its page from a click or a key at either width, and Ctrl asks for a tab of its own", () => {
  for (const open of [true, false]) {
    const commands = iconBarCommands();
    type Entry = {
      "aria-label": string;
      type: string;
      onClick: (event: { ctrlKey: boolean; metaKey: boolean }) => void;
    };
    function Bar() {
      const bar = IconBar({ open, currentPage: "User", ...commands });
      const assistant = Children.toArray(bar.props.children)
        .flatMap((group) =>
          isValidElement<{ children: ReactNode }>(group)
            ? Children.toArray(group.props.children)
            : [],
        )
        .find(
          (item) =>
            isValidElement<Entry>(item) &&
            item.props["aria-label"] === "Assistant",
        );
      if (!isValidElement<Entry>(assistant))
        throw new Error("Missing Assistant entry");
      // Enter and Space reach a button as a click, so the entry needs no key handler.
      expect(assistant.type).toBe("button");
      expect(assistant.props.type).toBe("button");
      assistant.props.onClick({ ctrlKey: false, metaKey: false });
      expect(commands.onChoose.mock.calls).toEqual([["Assistant"]]);
      expect(commands.onOpen).not.toHaveBeenCalled();
      assistant.props.onClick({ ctrlKey: true, metaKey: false });
      expect(commands.onOpen.mock.calls).toEqual([["Assistant"]]);
      expect(commands.onChoose.mock.calls).toEqual([["Assistant"]]);
      return null;
    }
    renderToStaticMarkup(<Bar />);
  }
});

test("the Assistant page says Coming soon under its own heading, and its tab and its entry name it", () => {
  expect(pageEntry("Assistant")).toEqual({
    page: "Assistant",
    icon: Bot,
    name: "Assistant",
  });
  expect(
    renderToStaticMarkup(
      <PageArea
        page="Assistant"
        active
        tabs={[]}
        change={vi.fn()}
        pages={libraryPages()}
      />,
    ),
  ).toMatch(
    /^<main[^>]*data-section="Assistant"[^>]*><h1[^>]*>Assistant<\/h1><p[^>]*>Coming soon<\/p><\/main>$/,
  );
});

async function settingsPanes(columns: readonly (1 | 3 | undefined)[]) {
  const { prelude } = await prerender(
    <BoardSettingsProvider>
      {columns.map((column) => (
        <PageArea
          key={column ?? 0}
          page="Settings"
          column={column}
          tabs={[]}
          change={vi.fn()}
          pages={[]}
        />
      ))}
    </BoardSettingsProvider>,
  );
  return new Response(prelude).text();
}

/** Each Theme section of the page as its rows of name, value, preview and whether it is checked. */
function themeSections(page: string) {
  return [
    ...page.matchAll(/<section [^>]*aria-label="Theme">.*?<\/section>/g),
  ].map(([section]) =>
    [
      ...section.matchAll(
        /<label[^>]*><input type="radio"([^>]*)\/><span[^>]*data-theme="([^"]+)"[^>]*><\/span>([^<]+)</g,
      ),
    ].map(([, input = "", preview, name]) => [
      name,
      input.match(/value="([^"]+)"/)?.[1],
      preview,
      input.includes('checked=""'),
    ]),
  );
}

const themeRows = (checked: string) =>
  [
    ["Dark", "dark"],
    ["Light", "light"],
    ["Midnight", "midnight"],
    ["Sepia", "sepia"],
  ].map(([name = "", id]) => [name, id, id, name === checked]);

test("Settings opens on Board appearance and keeps the other categories mounted out of sight", async () => {
  const page = await settingsPanes([undefined]);
  expect(
    [...page.matchAll(/<li><button type="button"([^>]*)>([^<]+)</g)].map(
      ([, current, name]) => [name, current],
    ),
  ).toEqual([
    ["Board appearance", ' aria-current="true"'],
    ["Theme", ""],
    ["Keyboard shortcuts", ""],
    ["Local library", ""],
    ["About", ""],
  ]);
  expect(page).toMatch(/<div><section [^>]*aria-label="Board appearance">/);
  expect(page).toContain('checked="" value="ocean"');
  expect(page).toContain('checked="" value="merida"');
  expect(page).toMatch(
    /<div hidden=""><section [^>]*aria-label="Theme"><h2>Theme<\/h2>.*<legend [^>]*>App colours<\/legend>/,
  );
  expect(themeSections(page)).toEqual([themeRows("Dark")]);
  expect(page).toMatch(
    /<div hidden=""><details [^>]*open=""><summary>Keyboard shortcuts<\/summary>/,
  );
  expect(page).toMatch(
    /<div hidden=""><section [^>]*aria-label="Local library">/,
  );
  expect(page).toContain("Import from a previous profile");
  expect(page).toMatch(
    /<div hidden=""><section [^>]*aria-label="About"><h2>About<\/h2>.*zobrist <!-- -->1\.2\.3<\/p>/,
  );
  expect(page.match(/ hidden=""/g)).toHaveLength(4);
});

function savedProfile(saved: Record<string, string>) {
  const values = new Map(Object.entries(saved));
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
}

/** Starts the desktop window on this storage and returns the attributes of its document. */
function startDesktop(storage: Pick<Storage, "getItem" | "setItem">) {
  const attributes = new Map<string, string>();
  vi.stubGlobal("window", { localStorage: storage });
  vi.stubGlobal("document", {
    documentElement: {
      setAttribute: (name: string, value: string) =>
        attributes.set(name, value),
    },
  });
  startTheme();
  return attributes;
}

/** The radio buttons of the Theme picker by value, as a player would press them. */
function themeRadios() {
  const radios = new Map<string, () => void>();
  const collect = (node: ReactNode) => {
    if (
      !isValidElement<{
        children?: ReactNode;
        type?: string;
        value?: string;
        onChange?: () => void;
      }>(node)
    )
      return;
    const { type, value, onChange, children } = node.props;
    if (node.type === "input" && type === "radio" && value && onChange)
      radios.set(value, onChange);
    for (const child of Children.toArray(children)) collect(child);
  };
  function Picker() {
    const picker = ThemeSettings();
    collect(picker);
    return picker;
  }
  renderToStaticMarkup(<Picker />);
  return radios;
}

test("a saved theme colours the window before Zobrist draws it", async () => {
  const document = startDesktop(savedProfile({ "zobrist.theme": "sepia" }));
  expect(document.get("data-theme")).toBe("sepia");
  expect(themeSections(await settingsPanes([undefined]))).toEqual([
    themeRows("Sepia"),
  ]);
});

test("Zobrist starts on Dark when the saved theme is absent, unknown or unreadable", async () => {
  for (const storage of [
    savedProfile({}),
    savedProfile({ "zobrist.theme": "neon" }),
    savedProfile({ "zobrist.theme": "Light" }),
    {
      getItem: () => {
        throw new Error("The operation is insecure.");
      },
      setItem: vi.fn(),
    },
  ]) {
    startDesktop(savedProfile({ "zobrist.theme": "midnight" }));
    const document = startDesktop(storage);
    expect(document.get("data-theme")).toBe("dark");
    expect(themeSections(await settingsPanes([undefined]))).toEqual([
      themeRows("Dark"),
    ]);
  }
});

test("choosing a theme recolours the window at once, checks it in every open Settings pane and leaves the board alone", async () => {
  const storage = savedProfile({});
  const document = startDesktop(storage);
  expect(document.get("data-theme")).toBe("dark");
  for (const [value, name] of [
    ["light", "Light"],
    ["midnight", "Midnight"],
    ["sepia", "Sepia"],
    ["dark", "Dark"],
    ["light", "Light"],
  ] as const) {
    themeRadios().get(value)?.();
    expect(document.get("data-theme")).toBe(value);
    expect(storage.values).toEqual(new Map([["zobrist.theme", value]]));
    const page = await settingsPanes([1, 3]);
    expect(themeSections(page)).toEqual([themeRows(name), themeRows(name)]);
    expect(page.match(/checked="" value="ocean"/g)).toHaveLength(2);
    expect(page.match(/checked="" value="merida"/g)).toHaveLength(2);
  }
  expect(ask).not.toHaveBeenCalledWith(
    expect.objectContaining({ type: "SetBoardAppearance" }),
  );
});

test("a theme that cannot be saved still applies until Zobrist closes", async () => {
  const document = startDesktop({
    getItem: () => null,
    setItem: () => {
      throw new Error("The quota has been exceeded.");
    },
  });
  themeRadios().get("midnight")?.();
  expect(document.get("data-theme")).toBe("midnight");
  expect(themeSections(await settingsPanes([undefined]))).toEqual([
    themeRows("Midnight"),
  ]);
});
