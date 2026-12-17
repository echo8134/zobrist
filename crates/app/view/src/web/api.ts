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
export type Summary = Revision & { title: string };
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

export function client(code: string) {
  let webErrors = false;

  async function request<T>(path: string, options?: RequestInit): Promise<T> {
    const response = await fetch(`/api/${path}`, {
      ...options,
      headers: {
        Authorization: `Bearer ${code}`,
        ...(options?.body ? { "Content-Type": "application/json" } : {}),
      },
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
    });
    const data = await response.json();
    if (!response.ok) throw new ApiError(response.status, data.error);
    if (path === "me")
      webErrors = response.headers.get("X-Zobrist-Web-Errors") === "1";
    return data;
  }

  return {
    me: () => request<User>("me"),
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
    analyses: () => request<{ items: Summary[] }>("analyses"),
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
