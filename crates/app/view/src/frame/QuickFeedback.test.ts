import { expect, test } from "vitest";
import { placeOf, reportOf } from "./QuickFeedback";

test("a report holds the kind, the sentence and only what the player adds", () => {
  const text = " The arrow keys stop working. ";
  expect(reportOf({ text })).toBe("The arrow keys stop working.");
  expect(
    reportOf({
      kind: "It's broken",
      text,
      place: "Board",
      app: "Zobrist desktop 1.2.3, Linux",
    }),
  ).toBe(
    "It's broken\n\nThe arrow keys stop working.\n\nPage: Board\nApp: Zobrist desktop 1.2.3, Linux",
  );
  expect(
    reportOf({
      kind: "I have an idea",
      text,
      steps: ["Opened Files", "Opened a board"],
    }),
  ).toBe(
    "I have an idea\n\nThe arrow keys stop working.\n\nLast steps: Opened Files, Opened a board",
  );
});

test("a kind without a sentence is no report yet", () => {
  expect(reportOf({ kind: "I like this", text: " \n", place: "Board" })).toBe(
    "",
  );
});

test("the page on view has a name that gives away no file and no game", () => {
  const files = { tabs: [], page: "Home", shownTab: undefined } as const;
  expect(placeOf(files)).toBe("Files");
  expect(placeOf({ ...files, page: "Settings" })).toBe("Settings");
  expect(placeOf({ ...files, shownTab: 3 })).toBe("Board");
  expect(
    placeOf({
      ...files,
      page: "Databases",
      documentPath: "/games/Ada against Grace.pgn",
    }),
  ).toBe("Database");
});
