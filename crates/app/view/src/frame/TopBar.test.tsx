import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import type { Shown, Tab } from "../board/tabs";
import { TopBar } from "./TopBar";

const start: Shown = { page: "Home", tabs: [], shownTab: undefined };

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
