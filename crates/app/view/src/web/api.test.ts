import { afterEach, expect, test, vi } from "vitest";
import { client } from "./api";

afterEach(() => {
  vi.restoreAllMocks();
});

const api = client("test-code");

test("reports only fixed browser errors with explicit server opt-in", async () => {
  const browser = new EventTarget();
  const session = client("synthetic-code");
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
});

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
