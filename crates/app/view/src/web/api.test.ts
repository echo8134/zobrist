import { afterEach, expect, test, vi } from "vitest";
import { type AnalysisIntent, ApiError, client, readSession } from "./api";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const api = client("test-code", vi.fn());

test("resumes a Google session and binds reads and writes to the original tab's session", async () => {
  const request = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(
      Response.json({
        google: true,
        nonce: "first-session",
        expiresAt: 1900000000,
      }),
    )
    .mockResolvedValueOnce(Response.json({ name: "Ada" }))
    .mockResolvedValueOnce(Response.json({ items: [] }))
    .mockResolvedValueOnce(new Response(null, { status: 401 }));
  const session = await readSession();
  expect(session).toEqual({
    google: true,
    nonce: "first-session",
    expiresAt: 1900000000,
  });
  if (!session.nonce) throw new Error("Missing session");
  const expired = vi.fn();
  const tab = client(session, expired);
  await expect(tab.me()).resolves.toEqual({ name: "Ada" });
  await expect(tab.analyses()).resolves.toEqual({ items: [] });
  expect(expired).not.toHaveBeenCalled();
  await expect(
    tab.save({ title: "Cup", pgn: "1. e4 *" }),
  ).rejects.toMatchObject({ status: 401 });
  expect(expired).toHaveBeenCalledTimes(1);
  expect(request.mock.calls.map(([url]) => url)).toEqual([
    "/auth/session",
    "/api/me",
    "/api/analyses",
    "/api/analyses",
  ]);
  for (const [url, options] of request.mock.calls) {
    expect(options).toMatchObject({
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
    });
    if (url !== "/auth/session") {
      expect(options?.headers).toHaveProperty(
        "X-Zobrist-Session",
        "first-session",
      );
      expect(options?.headers).not.toHaveProperty("Authorization");
    }
  }
});

test("signing out locks only tabs that share the session before WorkOS returns", async () => {
  const first = vi.fn();
  const other = vi.fn();
  const expiresAt = Math.floor(Date.now() / 1000) + 300;
  const current = client({ nonce: "current", expiresAt }, first);
  const next = client({ nonce: "different", expiresAt }, other);
  const locked = vi.fn();
  const tab = client({ nonce: "current", expiresAt }, locked);
  const stop = [current, next, tab].map((api) => api.watchSession(vi.fn()));
  try {
    current.notifySignOut();
    await vi.waitFor(() => expect(locked).toHaveBeenCalledOnce());
    expect(first).not.toHaveBeenCalled();
    expect(other).not.toHaveBeenCalled();
  } finally {
    for (const unsubscribe of stop) unsubscribe();
  }
});

test("warns a minute before expiry and ends an idle session without another request", () => {
  vi.useFakeTimers();
  vi.setSystemTime(1900000000000);
  const warn = vi.fn();
  const expired = vi.fn();
  const tab = client(
    {
      nonce: "first-session",
      expiresAt: 1900000120,
    },
    expired,
  );
  const stop = tab.watchSession(warn);
  vi.advanceTimersByTime(59999);
  expect(warn).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(warn).toHaveBeenCalledOnce();
  expect(expired).not.toHaveBeenCalled();
  vi.advanceTimersByTime(60000);
  expect(expired).toHaveBeenCalledWith("Session ended. Please sign in again.");
  stop();
});

test("neither warns nor signs out while a session has 30 days left", () => {
  vi.useFakeTimers();
  vi.setSystemTime(1900000000000);
  const days = 86_400_000;
  const warn = vi.fn();
  const expired = vi.fn();
  const tab = client(
    { nonce: "first-session", expiresAt: 1900000000 + 30 * 86_400 },
    expired,
  );
  const stop = tab.watchSession(warn);
  vi.advanceTimersByTime(30 * days - 60_001);
  expect(warn).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(warn).toHaveBeenCalledOnce();
  expect(expired).not.toHaveBeenCalled();
  vi.advanceTimersByTime(60_000);
  expect(expired).toHaveBeenCalledOnce();
  stop();
  const other = client(
    { nonce: "other-session", expiresAt: 1900000000 + 60 * 86_400 },
    expired,
  );
  other.watchSession(warn)();
  vi.advanceTimersByTime(60 * days);
  expect(warn).toHaveBeenCalledOnce();
  expect(expired).toHaveBeenCalledOnce();
});

test.each(["code", "Google"])(
  "reports only fixed browser errors with explicit server opt-in after %s sign-in",
  async (mode) => {
    const browser = new EventTarget();
    const session = client(
      mode === "code"
        ? "synthetic-code"
        : { nonce: "first-session", expiresAt: 1900000000 },
      vi.fn(),
    );
    const send = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({}));
    await session.me();
    const disabled = session.watchErrors(browser);
    browser.dispatchEvent(new Event("error"));
    disabled();
    expect(send).toHaveBeenCalledTimes(1);

    send
      .mockResolvedValueOnce(
        Response.json(
          {},
          {
            headers: { "X-Zobrist-Web-Errors": "1" },
          },
        ),
      )
      .mockRejectedValue(new Error("offline"));
    await session.me();
    const stop = session.watchErrors(browser);
    browser.dispatchEvent(
      Object.assign(new Event("error"), {
        message: "private.pgn",
        filename: "file:///synthetic",
        error: new Error("1. e4 {notes}"),
      }),
    );
    browser.dispatchEvent(
      Object.assign(new Event("unhandledrejection"), {
        reason: new Error("Bearer synthetic-code"),
      }),
    );
    stop();
    browser.dispatchEvent(new Event("error"));
    expect(
      send.mock.calls
        .slice(2)
        .map(([url, options]) => [url, options?.method, options?.body]),
    ).toEqual([
      ["/api/errors", "POST", '"script"'],
      ["/api/errors", "POST", '"promise"'],
    ]);
    if (mode === "Google") {
      for (const [, options] of send.mock.calls.slice(2)) {
        expect(options).toMatchObject({
          credentials: "same-origin",
          headers: { "X-Zobrist-Session": "first-session" },
          referrerPolicy: "no-referrer",
        });
      }
    }
  },
);

test("sends the code only as a bearer token, including on sign-in and paged reads", async () => {
  const request = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async () => Response.json({}));
  await api.me();
  await api.position("rapid", 1);
  await api.position("rapid", 2, "8/8/8/4k3/8/6K1/8/8 w - - 0 42");
  await api.game("rapid", 87);
  await api.analyses();
  await api.analysis("notes");
  expect(request.mock.calls.map(([url]) => url)).toEqual([
    "/api/me",
    "/api/collections/rapid/position?page=1",
    "/api/collections/rapid/position?page=2&fen=8%2F8%2F8%2F4k3%2F8%2F6K1%2F8%2F8+w+-+-+0+42",
    "/api/collections/rapid/games/87",
    "/api/analyses",
    "/api/analyses/notes",
  ]);
  for (const [, options] of request.mock.calls) {
    expect(options).toMatchObject({
      cache: "no-store",
      credentials: "omit",
      headers: { Authorization: "Bearer test-code" },
      redirect: "error",
    });
  }
});

test("copies a game, then restores an old PGN against the latest known version", async () => {
  const request = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(
      Response.json({ id: "notes", title: "Cup", pgn: "1. c4 *", version: 1 }),
    )
    .mockResolvedValueOnce(
      Response.json({ id: "notes", title: "Cup", pgn: "1. c4 *", version: 1 }),
    )
    .mockResolvedValueOnce(
      Response.json({ id: "notes", title: "Cup", pgn: "1. c4 *", version: 4 }),
    );
  await api.save({ title: "Cup", pgn: "1. c4 *" });
  const old = await api.analysis("notes", 1);
  const restored = await api.save(old, { id: "notes", version: 3 });
  expect(restored.version).toBe(4);
  expect(request).toHaveBeenNthCalledWith(
    1,
    "/api/analyses",
    expect.objectContaining({
      method: "POST",
      headers: {
        Authorization: "Bearer test-code",
        "Content-Type": "application/json",
      },
      body: '{"title":"Cup","pgn":"1. c4 *"}',
    }),
  );
  expect(request.mock.calls[1]?.[0]).toBe("/api/analyses/notes/versions/1");
  expect(request).toHaveBeenNthCalledWith(
    3,
    "/api/analyses/notes",
    expect.objectContaining({
      method: "PUT",
      headers: {
        Authorization: "Bearer test-code",
        "Content-Type": "application/json",
      },
      body: '{"title":"Cup","pgn":"1. c4 *","version":3}',
    }),
  );
});

test("a rejected write ends a code session without retrying it", async () => {
  const request = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({ id: "ada", name: "Ada" }))
    .mockResolvedValueOnce(new Response(null, { status: 401 }));
  const expired = vi.fn();
  const tab = client("test-code", expired);
  await tab.me();
  await expect(
    tab.save({ title: "Cup", pgn: "1. e4 *" }),
  ).rejects.toMatchObject({ status: 401 });
  expect(expired).toHaveBeenCalledWith("Session ended. Please sign in again.");
  expect(request).toHaveBeenCalledTimes(2);
});

test("reports rejected codes and stale edits without retrying a write", async () => {
  const request = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(
      Response.json({ error: "Invalid access code" }, { status: 401 }),
    )
    .mockResolvedValueOnce(
      Response.json({ error: "Newer version" }, { status: 409 }),
    );
  await expect(api.me()).rejects.toMatchObject({
    status: 401,
    message: "Invalid access code",
  });
  const draft = { title: "Notes", pgn: "1. d4 *" };
  await expect(
    api.save(draft, { id: "notes", version: 3 }),
  ).rejects.toMatchObject({ status: 409, message: "Newer version" });
  expect(request).toHaveBeenCalledTimes(2);
  expect(draft).toEqual({ title: "Notes", pgn: "1. d4 *" });
});

const opening = "1. e4 e5 2. Nf3 Nc6 *";

test.each<[string, AnalysisIntent, string]>([
  [
    "visiting a move",
    { type: "GoTo", place: [0, 0] },
    '{"pgn":"1. e4 e5 2. Nf3 Nc6 *","place":[0,0],"action":{"type":"Select"}}',
  ],
  [
    "visiting the start",
    { type: "GoTo", place: [] },
    '{"pgn":"1. e4 e5 2. Nf3 Nc6 *","place":[],"action":{"type":"Select"}}',
  ],
  [
    "playing a move",
    { type: "PlayMove", revision: 7, from: "g8", to: "f6", promotion: null },
    '{"pgn":"1. e4 e5 2. Nf3 Nc6 *","place":[0,0,0],"action":{"type":"Play","uci":"g8f6"}}',
  ],
  [
    "promoting a variation at the menu target",
    {
      type: "EditMove",
      revision: 3,
      editRevision: 1,
      place: [0, 0, 0, 1],
      action: { type: "PromoteVariation" },
    },
    '{"pgn":"1. e4 e5 2. Nf3 Nc6 *","place":[0,0,0,1],"action":{"type":"PromoteVariation"}}',
  ],
  [
    "commenting",
    { type: "SetComment", text: "Petrov" },
    '{"pgn":"1. e4 e5 2. Nf3 Nc6 *","place":[0,0,0],"action":{"type":"SetComment","text":"Petrov"}}',
  ],
  [
    "drawing",
    {
      type: "SetShapes",
      arrows: [{ color: "green", from: "g8", to: "f6" }],
      squares: [{ color: "red", square: "e5" }],
    },
    '{"pgn":"1. e4 e5 2. Nf3 Nc6 *","place":[0,0,0],"action":{"type":"SetShapes","arrows":[{"color":"green","from":"g8","to":"f6"}],"squares":[{"color":"red","square":"e5"}]}}',
  ],
])(
  "%s sends the draft, the place and one action",
  async (_name, intent, body) => {
    const request = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({}));
    await api.editAnalysis(opening, [0, 0, 0], intent);
    expect(request).toHaveBeenCalledExactlyOnceWith("/api/analysis-editor", {
      method: "POST",
      headers: {
        Authorization: "Bearer test-code",
        "Content-Type": "application/json",
      },
      body,
      signal: null,
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
    });
  },
);

test.each<["queen" | "rook" | "bishop" | "knight", string]>([
  ["queen", "a7b8q"],
  ["rook", "a7b8r"],
  ["bishop", "a7b8b"],
  ["knight", "a7b8n"],
])("promoting to a %s plays %s", async (promotion, uci) => {
  const request = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({}));
  await api.editAnalysis(
    "1. a4 b5 2. axb5 a6 3. bxa6 e6 4. a7 e5 *",
    [0, 0, 0, 0, 0, 0, 0, 0],
    { type: "PlayMove", from: "a7", to: "b8", promotion },
  );
  expect(request.mock.calls.map(([, options]) => options?.body)).toEqual([
    `{"pgn":"1. a4 b5 2. axb5 a6 3. bxa6 e6 4. a7 e5 *","place":[0,0,0,0,0,0,0,0],"action":{"type":"Play","uci":"${uci}"}}`,
  ]);
});

test("an edit passes its signal and returns the new draft, and a save sends only title, PGN and version", async () => {
  const pgn = "1. e4 e5 2. Nf3 Nc6 (2... Nf6) *";
  const picture = {
    fen: "rnbqkb1r/pppp1ppp/5n2/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3",
    place: [0, 0, 0, 1],
  };
  const request = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({ pgn, picture }))
    .mockResolvedValueOnce(
      Response.json({ id: "notes", title: "Petrov", pgn, version: 4 }),
    );
  const { signal } = new AbortController();
  const answer = await api.editAnalysis(
    opening,
    [0, 0, 0],
    { type: "PlayMove", from: "g8", to: "f6", promotion: null },
    signal,
  );
  expect(answer).toEqual({ pgn, picture });
  expect(request.mock.calls[0]?.[1]?.signal).toBe(signal);
  await api.save(
    { title: "Petrov", pgn: answer.pgn },
    { id: "notes", version: 3 },
  );
  expect(request).toHaveBeenLastCalledWith(
    "/api/analyses/notes",
    expect.objectContaining({
      method: "PUT",
      body: '{"title":"Petrov","pgn":"1. e4 e5 2. Nf3 Nc6 (2... Nf6) *","version":3}',
    }),
  );
});

const edited = { title: "Open game", pgn: "1. e4 e5 2. Nf3 *" };
const saved = { id: "notes", version: 1 };

test.each([
  [500, "A7C29D38E041", "A7C29D38E041"],
  [500, undefined, undefined],
  [500, "a7c29d38e041", undefined],
  [500, "A7C29D38E04", undefined],
  [500, "A7C29D38E0411", undefined],
  [500, ["A7C29D38E041"], undefined],
  [409, "A7C29D38E041", undefined],
])(
  "a save failing with status %i and reference %j exposes only a valid 500 reference",
  async (status, reference, expected) => {
    const request = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        Response.json({ error: "Save failed", reference }, { status }),
      );
    const error = await api.save(edited, saved).catch((reason) => reason);
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(status);
    expect(error.reference).toBe(expected);
    expect(request).toHaveBeenCalledOnce();
  },
);

test("retrying a failed save sends only the draft and version", async () => {
  const request = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(
      Response.json(
        { error: "Save failed", reference: "A7C29D38E041" },
        { status: 500 },
      ),
    )
    .mockResolvedValueOnce(
      Response.json({ id: "notes", ...edited, version: 2 }),
    );
  await expect(api.save(edited, saved)).rejects.toBeInstanceOf(ApiError);
  await expect(api.save(edited, saved)).resolves.toMatchObject({ version: 2 });
  expect(request.mock.calls.map(([, options]) => options?.body)).toEqual([
    '{"title":"Open game","pgn":"1. e4 e5 2. Nf3 *","version":1}',
    '{"title":"Open game","pgn":"1. e4 e5 2. Nf3 *","version":1}',
  ]);
});
