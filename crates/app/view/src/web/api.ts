export type User = {
  id: string;
  name: string;
  collections: { id: string; name: string }[];
};

export type Position = { fen: string; san: string };
type Players = { white: string; black: string; result: string; event: string };
export type Matches = {
  fen: string;
  moves: (Position & {
    games: number;
    white: number;
    draws: number;
    black: number;
  })[];
  games: (Players & { number: number; year: number | null; ply: number })[];
  total: number;
};

export type Game = Players & { pgn: string; positions: Position[] };
export type Draft = { title: string; pgn: string };
type Revision = { id: string; version: number };
type Summary = Revision & { title: string };
export type Library = { items: Summary[]; warning?: string };
export type Analysis = Revision & Draft;

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export function message(error: unknown) {
  return error instanceof ApiError
    ? error.message
    : "Could not reach Zobrist. Try again.";
}

export type Client = ReturnType<typeof client>;

type BrowserSession = { nonce: string; expiresAt: number };
type SessionInfo = { google: boolean } & (
  | BrowserSession
  | { nonce: null; expiresAt: null }
);
const ended = "Session ended. Please sign in again.";

export async function readSession(): Promise<SessionInfo> {
  const response = await fetch("/auth/session", {
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
  });
  if (!response.ok) throw new Error("Session unavailable");
  return response.json();
}

export function client(
  auth: string | (BrowserSession & { expired: (reason: string) => void }),
) {
  let webErrors = false;
  let tabs: BroadcastChannel | undefined;

  async function request<T>(path: string, options?: RequestInit): Promise<T> {
    const response = await fetch(`/api/${path}`, {
      ...options,
      headers: {
        ...(typeof auth === "string"
          ? { Authorization: `Bearer ${auth}` }
          : { "X-Zobrist-Session": auth.nonce }),
        ...(options?.body ? { "Content-Type": "application/json" } : {}),
      },
      credentials: typeof auth === "string" ? "omit" : "same-origin",
      cache: "no-store",
      redirect: "error",
    });
    if (response.status === 401 && typeof auth !== "string") {
      auth.expired(ended);
      throw new ApiError(401, ended);
    }
    const data = await response.json();
    if (!response.ok) throw new ApiError(response.status, data.error);
    if (path === "me")
      webErrors = response.headers.get("X-Zobrist-Web-Errors") === "1";
    return data;
  }

  return {
    nonce: typeof auth === "string" ? null : auth.nonce,
    me: (signal?: AbortSignal) =>
      request<User>("me", { signal: signal ?? null }),
    notifySignOut() {
      tabs?.postMessage("sign-out");
    },
    watchSession(warn: () => void) {
      if (typeof auth === "string") return () => {};
      tabs = new BroadcastChannel(`zobrist-sign-out-${auth.nonce}`);
      tabs.onmessage = () => auth.expired(ended);
      const remaining = auth.expiresAt * 1000 - Date.now();
      const warning = setTimeout(warn, Math.max(0, remaining - 60_000));
      const expiry = setTimeout(
        () => auth.expired(ended),
        Math.max(0, remaining),
      );
      return () => {
        tabs?.close();
        tabs = undefined;
        clearTimeout(warning);
        clearTimeout(expiry);
      };
    },
    watchErrors(browser: EventTarget) {
      if (!webErrors) return () => {};
      function report(kind: "script" | "promise") {
        // A failed report must never trigger another unhandled rejection.
        void request("errors", {
          method: "POST",
          body: JSON.stringify(kind),
          referrerPolicy: "no-referrer",
        }).catch(() => {});
      }
      const script = () => report("script");
      const promise = () => report("promise");
      browser.addEventListener("error", script);
      browser.addEventListener("unhandledrejection", promise);
      return () => {
        browser.removeEventListener("error", script);
        browser.removeEventListener("unhandledrejection", promise);
      };
    },
    position(id: string, page: number, fen?: string, signal?: AbortSignal) {
      const query = new URLSearchParams({ page: String(page) });
      if (fen) query.set("fen", fen);
      return request<Matches>(`collections/${id}/position?${query}`, {
        signal: signal ?? null,
      });
    },
    game: (id: string, number: number) =>
      request<Game>(`collections/${id}/games/${number}`),
    analyses: () => request<Library>("analyses"),
    analysis: (id: string, version?: number, signal?: AbortSignal) =>
      request<Analysis>(
        `analyses/${id}${version ? `/versions/${version}` : ""}`,
        { signal: signal ?? null },
      ),
    save({ title, pgn }: Draft, current?: Revision) {
      return request<Analysis>(
        current ? `analyses/${current.id}` : "analyses",
        {
          method: current ? "PUT" : "POST",
          body: JSON.stringify({ title, pgn, version: current?.version }),
        },
      );
    },
  };
}
