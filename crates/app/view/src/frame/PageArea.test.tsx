import type { EffectCallback } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { prerender } from "react-dom/static";
import { expect, test, vi } from "vitest";
import { BoardSettingsProvider } from "../board/BoardSettings";
import { components } from "../components/list";
import type { FileCollection } from "../generated/FileCollection";
import { PageArea } from "./PageArea";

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

test("Settings opens on Board appearance and keeps the other categories mounted out of sight", async () => {
  const { prelude } = await prerender(
    <BoardSettingsProvider>
      <PageArea page="Settings" tabs={[]} change={vi.fn()} pages={[]} />
    </BoardSettingsProvider>,
  );
  const page = await new Response(prelude).text();
  expect(
    [...page.matchAll(/<li><button type="button"([^>]*)>([^<]+)</g)].map(
      ([, current, name]) => [name, current],
    ),
  ).toEqual([
    ["Board appearance", ' aria-current="true"'],
    ["Keyboard shortcuts", ""],
    ["Local library", ""],
    ["About", ""],
  ]);
  expect(page).toMatch(/<div><section [^>]*aria-label="Board appearance">/);
  expect(page).toContain('checked="" value="ocean"');
  expect(page).toContain('checked="" value="merida"');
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
  expect(page.match(/ hidden=""/g)).toHaveLength(3);
});
