import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { text } from "node:stream/consumers";

export const sessionToken = "synthetic-session-token-0123456789abcdefghi";

/** The sign-in of the server for one account, without WorkOS behind it. */
export function accountServer(
  origin: () => string,
  /** What a sign-in lacks until the code 123456 finishes it. */
  secondStep?: "code" | "setUp",
) {
  const requests: string[] = [];
  let lacking: typeof secondStep;
  let challenge = "";
  let open = false;
  return {
    /** The requests to the sign-in so far, as "METHOD path". */
    requests,
    /** Takes the challenge that the browser would have brought to WorkOS. */
    expectChallenge(next: string) {
      challenge = next;
    },
    isOpen: () => open,
    /** The player finishes the second step on the website. */
    finish() {
      lacking = undefined;
    },
    /** Answers a request for the sign-in, and leaves every other one alone. */
    async handle(request: IncomingMessage, response: ServerResponse) {
      const bearer = request.headers.authorization;
      const known = open && bearer === `Bearer ${sessionToken}`;
      if (request.url === "/api/me" && known && lacking) {
        response.end(
          JSON.stringify({
            id: "workos:0a1b",
            collections: [],
            secondStep: lacking,
          }),
        );
        return true;
      }
      if (
        !request.url?.startsWith("/auth/desktop") &&
        request.url !== "/api/second-step"
      )
        return false;
      const wanted = `${request.method} ${request.url}`;
      requests.push(wanted);
      if (wanted === "GET /auth/desktop") {
        response.end('{"clientId":"client_fixture"}');
        return true;
      }
      const body = await text(request);
      if (request.headers.origin !== origin() || request.headers.cookie) {
        response.writeHead(403).end();
      } else if (wanted === "POST /auth/desktop") {
        const { code, verifier, ...rest } = JSON.parse(body);
        const accepted =
          code === "fixture" &&
          Object.keys(rest).length === 0 &&
          typeof verifier === "string" &&
          createHash("sha256").update(verifier).digest("base64url") ===
            challenge;
        if (!accepted) response.writeHead(403).end();
        else {
          open = true;
          lacking = secondStep;
          response.end(
            JSON.stringify({
              token: sessionToken,
              name: "Alice",
              sessionId: "session_One",
              expiresAt: Math.floor(Date.now() / 1000) + 300,
            }),
          );
        }
      } else if (wanted === "POST /api/second-step" && known) {
        if (JSON.parse(body).code === "123456") {
          lacking = undefined;
          response.writeHead(204).end();
        } else response.writeHead(422).end();
      } else if (wanted === "POST /auth/desktop/logout" && known) {
        open = false;
        response.writeHead(204).end();
      } else response.writeHead(401).end();
      return true;
    },
  };
}

/** Presses a button that opens the browser, and returns the address it opened. */
export async function browserAddress(
  app: WebdriverIO.Browser,
  directory: string,
  press: () => Promise<unknown>,
) {
  const addresses = join(directory, "browser-addresses");
  const read = () =>
    existsSync(addresses) ? readFileSync(addresses, "utf8") : "";
  const previous = read();
  await press();
  await app.waitUntil(() => read() !== previous);
  return new URL(read().slice(previous.length).trim());
}
