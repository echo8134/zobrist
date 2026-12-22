import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import type { Shown, Tab } from "../board/tabs";
import { ApplicationMenus, applicationMenus, TopBar } from "./TopBar";

const start: Shown = { page: "Home", tabs: [], shownTab: undefined };

function commands() {
  return {
    onOpenTab: vi.fn(),
    onOpenFiles: vi.fn(),
    iconBarOpen: true,
    onToggleIconBar: vi.fn(),
    splitAction: { name: "Split view", disabled: false, run: vi.fn() },
    onShowShortcuts: vi.fn(),
  };
}

test("File, View and Help list their entries and run the commands of the frame", () => {
  const frame = commands();
  const menus = applicationMenus({ ...frame, version: "1.2.3" });
  expect(
    menus.map(({ name, entries }) => [
      name,
      entries.map((entry) => ("separator" in entry ? "---" : entry.name)),
    ]),
  ).toEqual([
    ["File", ["New board", "Open…"]],
    ["View", ["Icon bar", "---", "Split view"]],
    ["Help", ["Keyboard shortcuts", "---", "Version 1.2.3"]],
  ]);
  const called = [
    ["New board", frame.onOpenTab],
    ["Open…", frame.onOpenFiles],
    ["Icon bar", frame.onToggleIconBar],
    ["Split view", frame.splitAction.run],
    ["Keyboard shortcuts", frame.onShowShortcuts],
  ] as const;
  for (const [chosen, command] of called) {
    const entry = menus
      .flatMap(({ entries }) => entries)
      .find((each) => "run" in each && each.name === chosen);
    if (!entry || !("run" in entry)) throw new Error(`Missing ${chosen}`);
    expect(entry.disabled).toBe(false);
    entry.run();
    expect(command).toHaveBeenCalledOnce();
    for (const [other, untouched] of called)
      if (other !== chosen) expect(untouched).not.toHaveBeenCalled();
    vi.mocked(command).mockClear();
  }
});

test("View checks the icon bar while it is open and Help shows the version once Rust answered", () => {
  const entriesOf = (iconBarOpen: boolean, version: string | undefined) =>
    applicationMenus({ ...commands(), iconBarOpen, version }).flatMap(
      ({ entries }) => entries,
    );
  expect(entriesOf(true, undefined)).toContainEqual(
    expect.objectContaining({ name: "Icon bar", checked: true }),
  );
  expect(entriesOf(false, undefined)).toContainEqual(
    expect.objectContaining({ name: "Icon bar", checked: false }),
  );
  expect(
    entriesOf(true, undefined).map((entry) =>
      "separator" in entry ? "---" : entry.name,
    ),
  ).toEqual([
    "New board",
    "Open…",
    "Icon bar",
    "---",
    "Split view",
    "Keyboard shortcuts",
  ]);
  expect(entriesOf(true, "0.9.0")).toContainEqual(
    expect.objectContaining({ name: "Version 0.9.0", disabled: true }),
  );
});

test("the menu row shows three closed menus and no shortcut reference before Help asks for it", () => {
  const row = renderToStaticMarkup(<ApplicationMenus {...commands()} />);
  expect(
    row.match(/<button[^>]*aria-label="[^"]*"[^>]*aria-haspopup="menu"[^>]*>/g),
  ).toEqual(
    ["File", "View", "Help"].map((name) =>
      expect.stringMatching(
        new RegExp(`aria-label="${name}".*aria-expanded="false"`),
      ),
    ),
  );
  expect(row).not.toContain('role="menu"');
  expect(row).not.toContain("<header");
  expect(row).not.toContain("<dialog");
});

function render(shown: Shown) {
  return renderToStaticMarkup(
    <TopBar
      shown={shown}
      iconBarOpen
      onToggleIconBar={vi.fn()}
      splitAction={{
        name: "Open in split view",
        disabled: false,
        run: vi.fn(),
      }}
      dropTarget={undefined}
      change={vi.fn()}
      onClose={vi.fn()}
      onDragTab={vi.fn()}
      onDropTab={vi.fn()}
      onCancelDrag={vi.fn()}
      onOpenTab={vi.fn()}
      onBeforeTabPress={vi.fn()}
      onCloseWithoutSaving={vi.fn()}
      onKeepTab={vi.fn()}
    />,
  );
}

test("the Files start page offers a split before a second tab exists", () => {
  const bar = render(start);
  expect(bar).toContain('aria-label="Open in split view"');
  expect(bar).toContain('title="Open in split view"');
  expect(bar).toContain('aria-label="Files"');
  expect(bar).not.toMatch(/role="tab"[^>]*>[^<]*<svg/);
});

test("tab titles have no icons and keep their preview, close and unsaved controls", () => {
  const bar = render({
    ...start,
    pages: [{ id: 1, page: "Events" }],
    preview: 1,
    documents: [{ path: "/league.pgn", title: "League", page: "Files" }],
    tabs: [
      {
        game: 7,
        picture: {
          tags: [{ name: "White", value: "Ada" }],
          unsaved: true,
        } as Tab["picture"],
        bottomSide: "white",
        gameData: "closed",
      },
    ],
    shownTab: 7,
  });
  const tabs = bar.match(/role="tab".*?<\/button>/g);
  expect(tabs).toHaveLength(3);
  expect(tabs?.join("")).not.toContain("<svg");
  expect(bar).toContain('title="Events · Preview"');
  expect(bar).not.toContain('aria-label="Keep Events"');
  expect(bar).toContain('aria-label="Close League"');
  expect(bar).toContain('aria-label="New game, not saved"');
  expect(bar).toContain('aria-label="Close New game"');
});

test("two views of a file show its path and select the focused copy", () => {
  const bar = render({
    ...start,
    documents: [
      { path: "/league.pgn", title: "League", page: "Files" },
      { path: "/league.pgn", title: "League", page: "Files", key: "copy" },
    ],
    documentPath: "copy",
    pairs: [
      {
        left: { document: "/league.pgn" },
        right: { document: "copy" },
        share: 50,
      },
    ],
  });
  expect(bar.match(/title="\/league\.pgn"/g)).toHaveLength(2);
  expect(bar).toContain('aria-description="Right view active"');
  expect(bar).toMatch(/aria-selected="true"[^>]*title="\/league\.pgn"/);
});

test("the split control names the active half and the picker has its own title", () => {
  const shown: Shown = {
    ...start,
    pages: [
      { id: 1, page: "Home" },
      { id: 2, page: "Home", picker: true },
    ],
    pairs: [{ left: { page: 1 }, right: { page: 2 }, share: 50 }],
    shownPage: 2,
  };
  const bar = render(shown);
  expect(bar).toContain('aria-label="Manage split view"');
  expect(bar).toContain('aria-description="Right view active"');
  expect(bar).toContain('aria-label="Open…"');
  expect(bar).not.toMatch(/role="tab"[^>]*>[^<]*<svg/);
  const stacked = render({
    ...shown,
    pairs: [
      { left: { page: 1 }, right: { page: 2 }, share: 50, stacked: true },
    ],
    shownPage: 1,
  });
  expect(stacked).toContain('aria-description="Top view active"');
  expect(stacked).toContain('aria-description="Bottom half of a split view"');
});
