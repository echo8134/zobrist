import { once } from "node:events";
import { createServer } from "node:http";
import { text } from "node:stream/consumers";

const portVariable = "ZOBRIST_TEST_EXPORT_PORT";

type PlayerReply = "games" | "empty" | "refused" | "hold";

const playerGames = [
  {
    createdAt: Date.parse("2026-02-01T00:00:00.000Z"),
    pgn: '[Event "February 1"]\n[Date "2026.02.01"]\n[White "RookExample"]\n[Black "Cedar"]\n[Result "1-0"]\n\n1. c4 e5 1-0',
  },
  {
    createdAt: Date.parse("2026-01-31T23:59:59.999Z"),
    pgn: '[Event "January 31"]\n[Date "2026.01.31"]\n[White "Birch"]\n[Black "RookExample"]\n[Result "0-1"]\n\n1. d4 d5 0-1',
  },
  {
    createdAt: Date.parse("2026-01-01T00:00:00.000Z"),
    pgn: '[Event "January 1"]\n[Date "2026.01.01"]\n[White "RookExample"]\n[Black "Aster"]\n[Result "1-0"]\n\n1. e4 e5 1-0',
  },
];

/** The launcher serves exports to the app. The spec chooses the next reply over loopback. */
export async function startGameExports() {
  let status = 503;
  let pgn = "";
  let playerReply = "refused";
  let releaseTablebase: ((status: number) => void) | undefined;
  const requests: string[] = [];
  const accountRequests: {
    method: string;
    path: string;
    bearer: string | null;
    fields?: Record<string, string>;
  }[] = [];
  let withdrawal = "204";
  let accountStatus = 200;
  let holdExchange = false;
  const server = createServer(async (request, response) => {
    if (request.method === "PUT" && request.url === "/hold-exchange") {
      holdExchange = (await text(request)) === "hold";
      if (!holdExchange) server.emit("release-exchange");
      response.writeHead(204).end();
      return;
    }
    if (request.url === "/account-requests") {
      if (request.method === "PUT") {
        accountRequests.length = 0;
        accountStatus = Number(request.headers["x-account-status"] ?? 200);
        withdrawal = await text(request);
        response.writeHead(204).end();
      } else {
        response.end(JSON.stringify(accountRequests));
      }
      return;
    }
    if (request.url === "/api/token" || request.url === "/api/account") {
      const method = request.method ?? "";
      const path = request.url;
      const bearer = request.headers.authorization ?? null;
      const record = { method, path, bearer };
      if (method === "POST") {
        const fields = Object.fromEntries(
          new URLSearchParams(await text(request)),
        );
        accountRequests.push({ ...record, fields });
        if (holdExchange) await once(server, "release-exchange");
        response.end(JSON.stringify({ access_token: "fixture-only-grant" }));
      } else {
        accountRequests.push(record);
        if (bearer !== "Bearer fixture-only-grant")
          response.writeHead(401).end();
        else if (method === "DELETE") {
          if (withdrawal === "disconnect") response.destroy();
          else response.writeHead(Number(withdrawal)).end();
        } else
          response
            .writeHead(accountStatus)
            .end(
              JSON.stringify({ id: "rookexample", username: "RookExample" }),
            );
      }
      return;
    }
    if (request.method === "PUT") {
      if (request.url === "/release-tablebase") {
        if (releaseTablebase === undefined) {
          response.writeHead(409).end();
          return;
        }
        releaseTablebase(Number(await text(request)));
        releaseTablebase = undefined;
        response.writeHead(204).end();
        return;
      }
      if (request.url === "/reply") {
        status = Number(request.headers["x-export-status"]);
        pgn = await text(request);
        requests.length = 0;
      } else if (request.url === "/player-reply") {
        const releasing = playerReply === "hold";
        playerReply = await text(request);
        if (releasing) server.emit("player-reply");
        else requests.length = 0;
      } else {
        response.writeHead(404).end();
        return;
      }
      response.writeHead(204).end();
      return;
    }
    if (request.url === "/requests") {
      response.end(requests.join("\n"));
      return;
    }

    const path = request.url ?? "/";
    const url = new URL(path, "http://127.0.0.1");
    requests.push(path);
    if (url.pathname === "/masters" || url.pathname === "/lichess") {
      if (request.headers.authorization !== "Bearer fixture-only-grant") {
        response.writeHead(401).end();
        return;
      }
      const online = url.pathname === "/lichess";
      if (online && url.searchParams.get("ratings") === "2000,2500") {
        response.writeHead(200, { "Content-Type": "application/json" }).end(
          JSON.stringify({
            white: 0,
            draws: 0,
            black: 0,
            moves: [],
            topGames: [],
            recentGames: [],
          }),
        );
        return;
      }
      const afterMove = url.searchParams.get("fen")?.includes(" b ");
      const uci = afterMove ? "e7e5" : "e2e4";
      const game = {
        uci,
        id: online ? "OnLine01" : "Master01",
        winner: "white",
        white: { name: "Ada", rating: 2350 },
        black: { name: "Ben", rating: 2280 },
        year: 2020,
        month: "2020-05",
        ...(online ? { speed: "rapid" } : { event: "Spring Open" }),
      };
      response.writeHead(200, { "Content-Type": "application/json" }).end(
        JSON.stringify({
          white: 10,
          draws: 5,
          black: 5,
          moves: [{ uci, white: 8, draws: 2, black: 2 }],
          topGames: [game],
          ...(online && {
            recentGames: [
              game,
              { ...game, id: "OnLine02", white: { name: "Eve", rating: 2310 } },
            ],
          }),
        }),
      );
      return;
    }
    if (
      url.pathname === "/masters/pgn/Master01" ||
      url.pathname === "/game/export/OnLine01" ||
      url.pathname === "/game/export/OnLine02"
    ) {
      const master = url.pathname.startsWith("/masters");
      if (
        request.headers.authorization !==
          (master ? "Bearer fixture-only-grant" : undefined) ||
        request.headers.accept !== "application/x-chess-pgn"
      ) {
        response.writeHead(403).end();
        return;
      }
      response
        .writeHead(200, { "Content-Type": "application/x-chess-pgn" })
        .end(
          `[White "${url.pathname.endsWith("02") ? "Eve" : "Ada"}"]\n[Black "Ben"]\n[Result "1-0"]\n\n1. e4 e5 2. Nf3 1-0\n`,
        );
      return;
    }
    if (url.pathname === "/standard") {
      const body = text(request);
      if (
        request.method !== "GET" ||
        request.headers.authorization !== undefined ||
        request.headers.cookie !== undefined ||
        releaseTablebase !== undefined
      ) {
        response.writeHead(400).end();
        return;
      }
      const status = await new Promise<number>((resolve) => {
        releaseTablebase = resolve;
      });
      if ((await body) !== "") {
        response.writeHead(400).end();
        return;
      }
      response.writeHead(status, { "Content-Type": "application/json" }).end(
        JSON.stringify({
          category: "draw",
          moves: [
            { uci: "e8d7", san: "Kxd7", category: "draw" },
            { uci: "e8f8", san: "Kf8", category: "win" },
          ],
        }),
      );
    } else if (
      request.method === "GET" &&
      request.url === "/game/export/Ab12Cd34" &&
      request.headers.accept === "application/x-chess-pgn"
    ) {
      response
        .writeHead(status, { "Content-Type": "application/x-chess-pgn" })
        .end(pgn);
    } else if (
      request.method === "GET" &&
      url.pathname === "/api/games/user/RookExample" &&
      request.headers.accept === "application/x-ndjson" &&
      url.searchParams.get("pgnInJson") === "true"
    ) {
      if (playerReply === "hold") await once(server, "player-reply");
      if (playerReply === "refused") {
        response.writeHead(404).end();
        return;
      }
      response.writeHead(200, { "Content-Type": "application/x-ndjson" });
      if (playerReply === "games") {
        const since = Number(url.searchParams.get("since"));
        const until = Number(url.searchParams.get("until"));
        for (const game of playerGames) {
          if (game.createdAt >= since && game.createdAt < until) {
            response.write(`${JSON.stringify(game)}\n`);
          }
        }
      }
      response.end();
    } else {
      response.writeHead(400).end();
    }
  });
  // A CLI built without fixtures reaches this listener as its HTTPS proxy.
  server.on("connect", (_request, socket) => socket.destroy());
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("The game export fixture needs a TCP port.");
  }
  process.env[portVariable] = String(address.port);
  return server.unref();
}

export const exportOrigin = () =>
  new URL(`http://127.0.0.1:${process.env[portVariable]}`);

async function setReply(
  path: string,
  body: string,
  headers: Record<string, string> = {},
) {
  const reply = await fetch(new URL(path, exportOrigin()), {
    method: "PUT",
    headers,
    body,
  });
  if (!reply.ok) {
    throw new Error("Could not set the game export fixture.");
  }
}

export function replyWith(status: number, pgn = "") {
  return setReply("/reply", pgn, { "x-export-status": String(status) });
}

export function replyWithPlayerGames(reply: PlayerReply) {
  return setReply("/player-reply", reply);
}

export function releaseTablebase(status: 200 | 503) {
  return setReply("/release-tablebase", String(status));
}

export async function exportPaths(): Promise<string[]> {
  const response = await fetch(new URL("/requests", exportOrigin()));
  const paths = await response.text();
  return paths === "" ? [] : paths.split("\n");
}

export async function exportRequests() {
  return (await exportPaths()).length;
}
