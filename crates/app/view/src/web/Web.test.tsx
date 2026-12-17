import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { Analyses, afterConflict, hasChanges } from "./Analyses";
import { client } from "./api";
import { Login, loginMessage } from "./Login";
import { Results } from "./References";

const current = { id: "cup", title: "Cup", version: 3, pgn: "1. e4 *" };

test("Google sign-in is optional and its form never submits a personal code", () => {
  const codeOnly = renderToStaticMarkup(
    <Login google={false} error="" signIn={vi.fn()} />,
  );
  expect(codeOnly).toContain("Personal access code");
  expect(codeOnly).not.toContain("/auth/google");
  const both = renderToStaticMarkup(<Login google error="" signIn={vi.fn()} />);
  expect(both).toMatch(
    /<form action="\/auth\/google" method="post"><button[^>]*>Sign in with Google<\/button><\/form>/,
  );
  expect(both).toContain("Personal access code");
});

test("an active session offers a deliberate return instead of another sign-in", () => {
  const page = renderToStaticMarkup(
    <Login google resume error="" signIn={vi.fn()} />,
  );
  expect(page).toContain("Continue existing session");
  expect(page).not.toContain("/auth/google");
  expect(page).not.toContain("Personal access code");
});

test.each([
  ["cancelled", "Google sign-in was cancelled."],
  ["denied", "Google sign-in was denied."],
  ["failed", "Google sign-in failed. Try again."],
  ["untrusted text", "Google sign-in failed. Try again."],
])("the login page shows only a fixed message for %s", (result, expected) => {
  const page = renderToStaticMarkup(
    <Login google error={loginMessage(result)} signIn={vi.fn()} />,
  );
  expect(page).toContain(`role="alert">${expected}</p>`);
  expect(page).not.toContain("untrusted text");
});

test("a game copy or a change to either field needs protection until saved", () => {
  expect(hasChanges()).toBe(false);
  expect(hasChanges({ title: "Cup", pgn: "1. e4 *" })).toBe(true);
  expect(hasChanges({ current, title: "Cup", pgn: "1. e4 *" })).toBe(false);
  expect(hasChanges({ current, title: "Open", pgn: "1. e4 *" })).toBe(true);
  expect(hasChanges({ current, title: "Cup", pgn: "1. d4 *" })).toBe(true);
});

test("a conflict keeps the draft on screen without offering another stale update", () => {
  const view = renderToStaticMarkup(
    <Analyses
      api={client("test-code")}
      editor={afterConflict({ current, title: "New title", pgn: "1. d4 *" })}
      edit={vi.fn()}
      saving={false}
      setSaving={vi.fn()}
    />,
  );
  expect(view).toContain('value="New title"');
  expect(view).toContain("1. d4 *");
  expect(view).not.toContain("1. e4 *");
  expect(view).toContain("Save a copy");
  expect(view).toContain("Reload latest");
  expect(view).not.toContain("Save analysis");
});

test("a short last page shows its original game and only pages back", () => {
  const view = renderToStaticMarkup(
    <Results
      matches={{
        fen: "8/8/8/4k3/8/6K1/8/8 w - - 0 42",
        moves: [],
        games: [
          {
            number: 537,
            white: "Ada",
            black: "Ben",
            result: "1/2-1/2",
            event: "Cup",
            year: null,
            ply: 82,
          },
        ],
        total: 101,
      }}
      page={2}
      goTo={vi.fn()}
      opening={false}
      open={vi.fn()}
      play={vi.fn()}
    />,
  );
  expect(view).toContain("All matching games end here.");
  expect(view).toContain("2 / 2");
  expect(view).toContain("#537 · Ada vs Ben · Cup");
  expect(view).toMatch(/aria-label="Next page"[^>]*disabled/);
  expect(view).not.toMatch(/aria-label="Previous page"[^>]*disabled/);
});

test("when a restore conflicts, Save a copy keeps the requested version unless it would lose unsaved edits", () => {
  const base = { id: "cup", version: 2, title: "Latest", pgn: "1. d4 *" };
  const previous = { id: "cup", version: 1, title: "Original", pgn: "1. e4 *" };
  const clean = afterConflict(
    { current: base, title: "Latest", pgn: "1. d4 *" },
    previous,
  );
  expect(clean.title).toBe("Original");
  expect(clean.pgn).toBe("1. e4 *");
  expect(clean.conflict).toContain("Version 1");
  expect(hasChanges(clean)).toBe(true);
  const dirty = afterConflict(
    { current: base, title: "My edits", pgn: "1. Nf3 *" },
    previous,
  );
  expect(dirty.title).toBe("My edits");
  expect(dirty.pgn).toBe("1. Nf3 *");
  expect(dirty.conflict).toContain("unsaved edits");
  expect(hasChanges(dirty)).toBe(true);
});

test("continuations keep the exact outcomes and share of all matches while opening a game", () => {
  const view = renderToStaticMarkup(
    <Results
      matches={{
        fen: "8/8/8/4k3/8/6K1/5P2/8 w - - 0 42",
        moves: [
          {
            san: "Kf3",
            fen: "8/8/8/4k3/8/5K2/5P2/8 b - - 1 42",
            games: 1_500_000,
            white: 0,
            draws: 1_499_999,
            black: 0,
          },
        ],
        games: [],
        total: 2_000_000,
      }}
      page={1}
      goTo={vi.fn()}
      opening
      open={vi.fn()}
      play={vi.fn()}
    />,
  );
  expect(view).toContain("1 move");
  expect(view).toMatch(/aria-label="Play Kf3"[^>]*disabled/);
  expect(view).toContain(
    "1500000 games, 0 white wins, 1499999 draws, 0 black wins",
  );
  expect(view).toContain('title="1,499,999"');
  expect(view).toContain("1.5M");
  expect(view).toContain("width:75%");
  expect(view).not.toContain("Games after");
});
