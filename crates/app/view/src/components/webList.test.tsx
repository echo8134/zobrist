import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { BoardPage } from "../board/BoardPage";
import type { Tab } from "../board/tabs";
import { Answered, Site } from "../component";
import { IconBar } from "../frame/IconBar";
import {
  compareTiles,
  faces,
  kinds,
  mayAdd,
  startTiling,
  type TileKind,
} from "../frame/tiles";
import { Phone } from "../phone/Phone";
import { cloudAccountChanged } from "../web/cloudAccount";
import { sitePages } from "../web/pages";
import { cloudSession } from "./databases/positionSearch";

const ask = vi.hoisted(() =>
  vi.fn<(request: unknown) => Promise<unknown>>(() => new Promise(() => {})),
);
vi.mock("../ipc", async (original) => ({
  ...(await original<typeof import("../ipc")>()),
  ask,
}));
// Static rendering has no snapshot of the server to start from.
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useSyncExternalStore: (_: unknown, current: () => unknown) => current(),
}));
vi.mock("./list", () => import("./webList"));

test("the web app offers the tiles that work there and no comparison of databases", () => {
  expect(Object.keys(kinds)).toEqual([
    "Board",
    "Notation",
    "Engine",
    "Database",
    "Comments",
  ]);
  const asked: TileKind[] = ["Comments", "Engine", "Database"];
  expect(asked.filter((kind) => mayAdd(startTiling, kind))).toEqual([
    "Comments",
    "Engine",
    "Database",
  ]);
  expect(compareTiles(startTiling)).toBeUndefined();
});

test("the toolbar of the board offers the Cloud and nothing for databases on a device", () => {
  const tab: Tab = {
    game: 7,
    picture: {
      place: [0],
      tags: [],
      notation: [],
      legalMoves: [],
      fen: "8/8/8/8/8/8/4k3/7K w - - 0 1",
    } as Partial<Tab["picture"]> as Tab["picture"],
    bottomSide: "white",
    gameData: "closed",
    sequence: undefined,
  };
  const page = renderToStaticMarkup(
    <Answered value={(type) => type.includes("Cloud")}>
      <BoardPage
        tab={tab}
        boards={{
          change: vi.fn(),
          now: () => tab,
          selected: () => tab.game,
          recentGames: () => [],
          protectCopy: vi.fn(),
          saveTarget: vi.fn(),
          app: { openOnBoard: vi.fn(), tell: vi.fn() },
        }}
        tiles={{
          view: [],
          layout: [],
          layer: () => null,
          restore: undefined,
          showEvaluation: undefined,
          analysis: { targets: [], add: undefined, close: vi.fn() },
          databases: {
            comparisonTarget: undefined,
            showComparison: undefined,
            closeComparison: undefined,
            addReference: undefined,
          },
        }}
        faces={faces}
        side={undefined}
        focused
      />
    </Answered>,
  );
  expect(page).toContain('aria-label="Zobrist Cloud"');
  expect(page).not.toContain('aria-label="Compare"');
  expect(page).not.toContain('aria-label="Repertoire moves"');
});

test("a sign-in asks for the collections of that account", async () => {
  const collections = [{ id: "archive", name: "Archive" }];
  ask.mockResolvedValue({ answer: { type: "Connected", collections } });
  cloudSession.connect();
  await vi.waitFor(() =>
    expect(cloudSession.current()).toEqual({ type: "Connected", collections }),
  );
  ask.mockClear();
  ask.mockResolvedValue({ answer: { type: "Connected", collections: [] } });
  cloudAccountChanged();
  expect(ask.mock.calls).toEqual([[{ type: "ConnectCloud" }]]);
  await vi.waitFor(() =>
    expect(cloudSession.current()).toEqual({
      type: "Connected",
      collections: [],
    }),
  );
});

function entries(site: ComponentProps<typeof Site>["value"]) {
  const command = vi.fn();
  const bar = renderToStaticMarkup(
    <Answered value={() => false}>
      <Site value={site}>
        <IconBar
          open
          currentPage="Home"
          assistantOpen={false}
          onAssistant={command}
          onChoose={command}
          onOpen={command}
          onDrag={command}
          onDrop={command}
          onCancelDrag={command}
        />
      </Site>
    </Answered>,
  );
  const labels = [...bar.matchAll(/<button[^>]* aria-label="([^"]+)"/g)];
  return labels.map((match) => match[1]);
}

test("the icon bar of the web app names only pages that work there", () => {
  const parts = { user: "", feedback: "", privacy: false };
  expect(entries(sitePages({ ...parts, administration: false }))).toEqual([
    "Files",
    "Feedback",
    "User",
    "Settings",
  ]);
  expect(entries(sitePages({ ...parts, administration: "Accounts" }))).toEqual([
    "Files",
    "Administration",
    "Feedback",
    "User",
    "Settings",
  ]);
});

test("the phone view stands without the engine that the web app leaves out", () => {
  expect(renderToStaticMarkup(<Phone inBrowser />)).toContain("<main");
});
