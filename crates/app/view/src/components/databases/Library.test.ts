import { expect, test } from "vitest";
import { blankCard, type Cards, groupCollections } from "./Library";

const club = { name: "Club.zobrist", path: "/games/Club.zobrist" };
const archive = { name: "Archive.zobrist", path: "/opening/Archive.zobrist" };
const league = { name: "League.zobrist", path: "/games/League.zobrist" };
const lines = { name: "Lines.zobrist", path: "/opening/Lines.zobrist" };
const entries = [club, archive, league, lines];
const cards: Cards = {
  [archive.path]: { ...blankCard, role: "Reference", title: "Club" },
  [lines.path]: { ...blankCard, role: "WhiteRepertoire" },
};

test("databases stand in the group of their role and count once", () => {
  const listing = groupCollections(entries, cards);
  expect(listing.count).toBe(4);
  expect(listing.names.get("Club")).toBe(2);
  expect(listing.groups.get("General")).toEqual([club, league]);
  expect(listing.groups.get("Reference")).toEqual([archive]);
});

test("a favorite comes first in its own group and leaves the other order alone", () => {
  const cup = { name: "Cup.zobrist", path: "/games/Cup.zobrist" };
  const starred: Cards = {
    ...cards,
    [cup.path]: { ...blankCard, favorite: true },
  };
  const { groups } = groupCollections([...entries, cup], starred);
  expect(groups.get("General")).toEqual([cup, club, league]);
  expect(groups.get("Reference")).toEqual([archive]);
});

test("the repertoire lists only databases with a repertoire role", () => {
  const listing = groupCollections(entries, cards, true);
  expect(listing.count).toBe(1);
  expect([...listing.groups]).toEqual([["WhiteRepertoire", [lines]]]);
});
