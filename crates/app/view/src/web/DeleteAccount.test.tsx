import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, test, vi } from "vitest";
import { client, type User } from "./api";
import {
  DeleteAccountQuestion,
  deleteAccount,
  mayDelete,
  takeDeleted,
} from "./DeleteAccount";
import { UserPage } from "./pages";

/** What happened, in its order. */
let steps: string[];
vi.mock("./boards", () => ({
  forgetGames: async () => void steps.push("games"),
}));
const request = vi.fn<typeof fetch>();
/** What the browser keeps, or nothing when it denies its storage. */
let kept: Map<string, string> | undefined;

beforeEach(() => {
  steps = [];
  const storage = new Map<string, string>();
  const local = new Map([
    ["zobrist.training.ann.1", '{"at":1}'],
    ["zobrist.training.ben.1", '{"at":2}'],
  ]);
  kept = local;
  vi.stubGlobal("window", {
    get localStorage() {
      if (!kept) throw new Error("Denied");
      // A real one shows its keys as members too.
      return Object.create(
        { removeItem: (key: string) => local.delete(key) },
        Object.getOwnPropertyDescriptors(Object.fromEntries(local)),
      );
    },
    sessionStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    },
    location: { assign: (address: string) => steps.push(`go to ${address}`) },
  });
  vi.stubGlobal("fetch", request);
});

const session = { nonce: "abc", expiresAt: 0 };
const api = client(session, vi.fn());
const ann: User = {
  id: "ann",
  name: "Ann",
  email: "ann@example.com",
  tier: "free",
  usedBytes: 0,
  administrator: false,
  state: "active",
  storageBytes: 1024,
  collections: [],
};

test("the browser gives up the account only after the server has deleted it, then leaves the sign-in service too", async () => {
  request.mockImplementation(async (url, options) => {
    steps.push(`${options?.method} ${url}`);
    return Response.json({ signOut: "https://sign-in.example/logout?id=1" });
  });
  await deleteAccount(api, "ann", () => steps.push("page"));
  expect(steps).toEqual([
    "DELETE /api/me",
    "page",
    "games",
    "go to https://sign-in.example/logout?id=1",
  ]);
  expect([...(kept ?? [])]).toEqual([["zobrist.training.ben.1", '{"at":2}']]);
  // The sign-in page says it once.
  expect(takeDeleted()).toBe(true);
  expect(takeDeleted()).toBe(false);
});

test("without a session at a sign-in service the start page follows, also in a browser that keeps nothing", async () => {
  kept = undefined;
  request.mockResolvedValue(Response.json({ signOut: null }));
  await deleteAccount(api, "ann", vi.fn());
  expect(steps).toEqual(["games", "go to /"]);
});

test("a refused deletion keeps everything in the browser", async () => {
  request.mockResolvedValue(
    Response.json({ error: "This account cannot go." }, { status: 409 }),
  );
  const forget = vi.fn();
  await expect(deleteAccount(api, "ann", forget)).rejects.toThrow(
    "This account cannot go.",
  );
  request.mockRejectedValue(new TypeError("Failed to fetch"));
  await expect(deleteAccount(api, "ann", forget)).rejects.toThrow(
    "Failed to fetch",
  );
  expect(forget).not.toHaveBeenCalled();
  expect(steps).toEqual([]);
  expect(kept?.size).toBe(2);
  expect(takeDeleted()).toBe(false);
});

test("an old sign-in asks for a new one and keeps everything in the browser", async () => {
  const refused = vi.fn();
  api.watchAccess(refused);
  request.mockResolvedValue(
    Response.json(
      { error: "Sign in again to delete your account.", code: "signInAgain" },
      { status: 403 },
    ),
  );
  await expect(deleteAccount(api, "ann", vi.fn())).rejects.toMatchObject({
    message: "Sign in again to delete your account.",
    signInAgain: true,
  });
  expect(steps).toEqual([]);
  expect(refused).not.toHaveBeenCalled();
  // Without the code the account has lost its access.
  request.mockResolvedValue(
    Response.json({ error: "This account is blocked." }, { status: 403 }),
  );
  await expect(deleteAccount(api, "ann", vi.fn())).rejects.toMatchObject({
    message: "This account is blocked.",
    signInAgain: false,
  });
  expect(refused).toHaveBeenCalledOnce();
});

test("only a player with a session of their own can delete the account", () => {
  expect(mayDelete(api, ann)).toBe(true);
  expect(mayDelete(api, { ...ann, administrator: true })).toBe(false);
  expect(mayDelete(client("code", vi.fn()), ann)).toBe(false);
  const page = (askToDelete: (() => void) | undefined) =>
    renderToStaticMarkup(
      <UserPage
        api={api}
        user={ann}
        signingOut={{ start: vi.fn(), busy: false, notice: "" }}
        askToDelete={askToDelete}
      />,
    );
  expect(page(vi.fn())).toContain(">Delete account</button>");
  expect(page(undefined)).not.toContain("Delete account");
});

test("the question says what goes and that it cannot be undone, and starts on Cancel", () => {
  const question = renderToStaticMarkup(
    <DeleteAccountQuestion
      run={vi.fn()}
      signInAgain={vi.fn()}
      stay={vi.fn()}
    />,
  );
  expect(question).toContain(
    "This deletes your saved games, your feedback, your name and your email address from Zobrist, and your open games and puzzle results from this browser. It cannot be undone.",
  );
  expect(
    [...question.matchAll(/<button[^>]*>([^<]+)</g)].map(([, name]) => name),
  ).toEqual(["Cancel", "Delete account"]);
});
