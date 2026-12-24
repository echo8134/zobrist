import { expect, test } from "vitest";
import { blankCard, type Cards, groupCollections } from "./Library";

const games = { name: "Club.zobrist", path: "/games/Club.zobrist" };
const reference = { name: "Archive.zobrist", path: "/opening/Archive.zobrist" };
const entries = [games, reference];
const cards: Cards = {
  [games.path]: { ...blankCard, role: "MyGames", favorite: true },
  [reference.path]: { ...blankCard, role: "Reference", title: "Club" },
};

test("a favorite stays in its role and is counted once", () => {
  const listing = groupCollections(entries, cards, "", "All files");
  expect(listing.count).toBe(2);
  expect(listing.names.get("Club")).toBe(2);
  expect(listing.groups.get("MyGames")).toEqual([games]);
  const favorites = groupCollections(entries, cards, "my games", "Favorites");
  expect(favorites.groups.get("MyGames")).toEqual([games]);
  expect(favorites.count).toBe(1);
  expect(groupCollections(entries, cards, "archive", "Favorites").count).toBe(
    0,
  );
});

test("a search finds a database title without its accents", () => {
  const titled = { [games.path]: { ...blankCard, title: "Łódź" } };
  expect(groupCollections([games], titled, "lodz", "All files").count).toBe(1);
});

test("file type and text filters intersect without losing paths or aliases", () => {
  for (const query of ["REFERENCE", "archive.zobrist", "/opening", " Club "]) {
    expect(
      groupCollections(entries, cards, query, "Databases").groups.get(
        "Reference",
      ),
    ).toEqual([reference]);
  }
  for (const kind of ["Folders", "PGN files"] as const) {
    expect(groupCollections(entries, cards, "", kind).count).toBe(0);
  }
  expect(groupCollections(entries, cards, "missing", "All files").count).toBe(
    0,
  );
});
