import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, test, vi } from "vitest";
import { BoardIdentity, type Component } from "../component";
import { client } from "./api";
import { watchDrafts } from "./drafts";
import { signOutObstacle, sitePages, UserPage } from "./pages";

const open = vi.hoisted(() => ({ games: [7], unsaved: 0, saving: false }));
vi.mock("./boards", () => ({
  openBoards: async () => ({
    games: { numbers: () => open.games },
    keeper: { unsaved: () => open.unsaved, saving: () => open.saving },
  }),
}));
afterEach(() => {
  Object.assign(open, { games: [7], unsaved: 0, saving: false });
});

const account = {
  id: "ann",
  name: "Ann",
  email: "ann@example.com",
  tier: "free",
  usedBytes: 0,
  administrator: false,
  state: "active",
  storageBytes: 1024,
  collections: [],
} as const;

test("the page User names the account and signs it out with the session of this tab", () => {
  const page = (auth: Parameters<typeof client>[0]) =>
    renderToStaticMarkup(
      <UserPage
        api={client(auth, vi.fn())}
        user={{ ...account, collections: [] }}
        signOut={vi.fn()}
        reopen={vi.fn()}
      />,
    );
  const session = page({ nonce: "abc", expiresAt: 0 });
  expect(session).toContain("Signed in as <bdi>Ann</bdi>");
  expect(session).toContain("ann@example.com");
  expect(session).toMatch(
    /<form [^>]*action="\/auth\/logout" method="post"[^>]*><input type="hidden" name="nonce" value="abc"\/><button type="submit"[^>]*>Sign out<\/button><\/form>/,
  );
  // An access code has no session on the server that the form could end.
  expect(page("code")).not.toContain("nonce");
});

test("signing out waits for a save and an unfinished comment, and asks about unsaved games", async () => {
  expect(await signOutObstacle()).toBe(0);
  open.unsaved = 2;
  expect(await signOutObstacle()).toBe(2);

  const board = {};
  const drafts = new Set<object>();
  const beside: NonNullable<Component["beside"]> = {
    view: () => null,
    hasDraft: (shown, changedOnly) => changedOnly && drafts.has(shown),
    tile: {
      name: "Notation",
      limit: 1,
      minimum: { width: 1, height: 1 },
      zone: "Notation",
    },
  };
  const { view: View } = watchDrafts({ beside }).beside;
  renderToStaticMarkup(
    <BoardIdentity value={board}>
      <View game={{ id: 7 } as never} app={{} as never} focused={false} />
    </BoardIdentity>,
  );
  expect(await signOutObstacle()).toBe(2);
  drafts.add(board);
  expect(await signOutObstacle()).toBe(
    "You have not finished a comment. Go back to its game and save or cancel it before you sign out.",
  );
  // The player closed that game and gave the comment up.
  open.games = [8];
  expect(await signOutObstacle()).toBe(2);

  open.saving = true;
  expect(await signOutObstacle()).toBe(
    "A game is still being saved. Try again in a moment.",
  );
});

test("Settings shows Privacy only where the server keeps a log, and always the licenses", () => {
  const parts = { user: "", feedback: "", administration: false };
  expect(Object.keys(sitePages({ ...parts, privacy: false }).settings)).toEqual(
    ["Licenses"],
  );
  const { settings } = sitePages({ ...parts, privacy: "Log" });
  expect(Object.keys(settings)).toEqual(["Privacy", "Licenses"]);
  const { Licenses } = settings;
  expect(renderToStaticMarkup(Licenses)).toContain(
    'href="/pieces/cburnett/LICENSE.txt"',
  );
});
