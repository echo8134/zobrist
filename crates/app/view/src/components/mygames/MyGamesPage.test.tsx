import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import type { PageApp } from "../../component";
import type { CollectionCard } from "../../generated/CollectionCard";
import {
  importReport,
  LichessImport,
  MyGamesList,
  MyGamesPage,
  myGamesRows,
} from "./MyGamesPage";

const card: CollectionCard = {
  title: "",
  role: "MyGames",
  favorite: false,
  searches: [],
};
const club = { name: "MyOTBGames.zobrist", path: "/club/MyOTBGames.zobrist" };
const online = { name: "MyOTBGames.zobrist", path: "/web/MyOTBGames.zobrist" };
const openings = { name: "Openings.zobrist", path: "/books/Openings.zobrist" };

test("only collections used as My games are listed, each one once", () => {
  expect(
    myGamesRows(
      [club, openings],
      {
        [club.path]: card,
        [openings.path]: { ...card, role: "Reference" },
      },
      [],
    ),
  ).toEqual([
    {
      path: "/club/MyOTBGames.zobrist",
      name: "MyOTBGames.zobrist",
      title: "MyOTBGames",
      subtitle: "",
      tags: [],
    },
  ]);
  expect(myGamesRows([club, openings], {}, [])).toEqual([]);
});

test("only file names lose the extension, never a custom title", () => {
  const rows = myGamesRows(
    [club, online],
    {
      [club.path]: { ...card, title: "Blitz.zobrist" },
      [online.path]: { ...card, title: "Blitz" },
    },
    [],
  );
  expect(rows.map(({ title, subtitle }) => [title, subtitle])).toEqual([
    ["Blitz.zobrist", ""],
    ["Blitz", ""],
  ]);
});

test("a title from Files replaces the file name and equal titles show their paths", () => {
  expect(
    myGamesRows(
      [club, online, openings],
      {
        [club.path]: card,
        [online.path]: card,
        [openings.path]: { ...card, title: "Tournaments" },
      },
      [],
    ),
  ).toEqual([
    {
      path: "/club/MyOTBGames.zobrist",
      name: "MyOTBGames.zobrist",
      title: "MyOTBGames",
      subtitle: "/club/MyOTBGames.zobrist",
      tags: [],
    },
    {
      path: "/web/MyOTBGames.zobrist",
      name: "MyOTBGames.zobrist",
      title: "MyOTBGames",
      subtitle: "/web/MyOTBGames.zobrist",
      tags: [],
    },
    {
      path: "/books/Openings.zobrist",
      name: "Tournaments",
      title: "Tournaments",
      subtitle: "",
      tags: [],
    },
  ]);
});

test("a tag that is shown in My games lists its collections once and a hidden tag cancels nothing", () => {
  const blitz = {
    name: "My Blitz Games",
    showInMyGames: true,
    collections: [online.path, openings.path],
  };
  const rapid = {
    name: "My Rapid Games",
    showInMyGames: true,
    collections: [online.path],
  };
  const drafts = {
    name: "Drafts",
    showInMyGames: false,
    collections: [club.path, online.path],
  };
  const general = { ...card, role: "General" } as const;
  const cards = {
    [club.path]: general,
    [online.path]: card,
    [openings.path]: general,
  };
  expect(
    myGamesRows([club, online, openings], cards, [blitz, drafts, rapid]),
  ).toEqual([
    {
      path: "/web/MyOTBGames.zobrist",
      name: "MyOTBGames.zobrist",
      title: "MyOTBGames",
      subtitle: "",
      tags: ["My Blitz Games", "Drafts", "My Rapid Games"],
    },
    {
      path: "/books/Openings.zobrist",
      name: "Openings.zobrist",
      title: "Openings",
      subtitle: "",
      tags: ["My Blitz Games"],
    },
  ]);
  expect(
    myGamesRows(
      [club, openings],
      { [club.path]: general, [openings.path]: general },
      [{ ...blitz, showInMyGames: false }, drafts],
    ),
  ).toEqual([]);
});

test("the page starts with its toolbar, where Import waits closed, and has no title of its own", () => {
  const page = renderToStaticMarkup(<MyGamesPage app={{} as PageApp} active />);
  expect(page).toMatch(
    /^<div role="toolbar" aria-label="My games"[^>]*><div[^>]*><button[^>]* aria-haspopup="menu" aria-expanded="false">.*?Import/,
  );
  expect(page).not.toContain('role="menu"');
  expect(page).not.toMatch(/<h\d/);
});

test("an empty page says how to add a collection", () => {
  const page = renderToStaticMarkup(<MyGamesList rows={[]} open={vi.fn()} />);
  expect(page).toContain(
    "No collections here yet. In Files, open the menu of a database and choose Use as, then My games, or add a tag that shows in My games. Import brings in your Lichess games.",
  );
  expect(page).not.toContain("<li");
});

test("the Lichess import shows the linked name and the date range", () => {
  const linked = renderToStaticMarkup(
    <LichessImport
      account={{ state: "Connected", name: "RookExample" }}
      error=""
      job={undefined}
      start={vi.fn()}
      connect={vi.fn()}
      close={vi.fn()}
    />,
  );
  expect(linked).toContain("Connected as RookExample");
  expect(linked.match(/type="date"/g)).toHaveLength(2);
  expect(linked).toMatch(
    /<button type="submit"[^>]* disabled="">Import games<\/button>/,
  );
  expect(linked).not.toContain("Open User");
});

test("a running import locks the dates and a refused one keeps its reason on the page", () => {
  const panel = (job: { busy: boolean; failed: boolean; message: string }) =>
    renderToStaticMarkup(
      <LichessImport
        account={{ state: "Connected", name: "RookExample" }}
        error=""
        job={job}
        start={vi.fn()}
        connect={vi.fn()}
        close={vi.fn()}
      />,
    );
  const running = panel({
    busy: true,
    failed: false,
    message: "Importing games…",
  });
  expect(running.match(/type="date"[^>]* disabled=""/g)).toHaveLength(2);
  expect(running).toContain("<output>Importing games…</output>");
  expect(
    panel({ busy: false, failed: true, message: "Player not found." }),
  ).toMatch(/<output class="[^"]*refusal[^"]*">Player not found\.<\/output>/);
});

test("the report names what was added, what was known and what was left out", () => {
  expect(
    importReport({ added: 2, skipped: 1, leftOut: 1 }, "Lichess RookExample"),
  ).toBe(
    "Added 2 games to Lichess RookExample. Skipped 1 game already in the collection. Left out 1 game that zobrist could not read, such as a chess variant.",
  );
  expect(
    importReport({ added: 1, skipped: 0, leftOut: 0 }, "Lichess RookExample"),
  ).toBe("Added 1 game to Lichess RookExample.");
  expect(
    importReport({ added: 0, skipped: 3, leftOut: 0 }, "Lichess RookExample"),
  ).toBe("No new games. Skipped 3 games already in the collection.");
  expect(
    importReport({ added: 0, skipped: 0, leftOut: 0 }, "Lichess RookExample"),
  ).toBe("No new games.");
});

test("without a linked account the import leads to User and offers no dates", () => {
  for (const account of [
    { state: "NotConnected" },
    { state: "Waiting" },
    { state: "Refused", message: "Lichess did not connect the account." },
  ] as const) {
    const page = renderToStaticMarkup(
      <LichessImport
        account={account}
        error=""
        job={undefined}
        start={vi.fn()}
        connect={vi.fn()}
        close={vi.fn()}
      />,
    );
    expect(page).toContain("No Lichess account is connected.");
    expect(page).toContain("Open User");
    expect(page).not.toContain('type="date"');
  }
});
