import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { expect } from "@wdio/globals";
import { visitPage } from "./desktop-session";

const zobrist = (app: WebdriverIO.Browser) =>
  app.$('section[aria-labelledby="zobrist-account"]');

async function expectOtherProvidersDisabled(app: WebdriverIO.Browser) {
  await expect(zobrist(app).$("button*=Apple")).toBeDisabled();
  // Matches both "email" and "Email".
  await expect(zobrist(app).$("button*=mail")).toBeDisabled();
}

describe("optional Zobrist account", () => {
  it("shows the account without any way to sign in when no client is configured", async () => {
    const work = mkdtempSync(join(tmpdir(), "zobrist-signed-out-"));
    const profile = join(work, "data", "io.github.echo8134.zobrist.nightly");
    try {
      await visitPage(work, "User", async (app) => {
        await expect(zobrist(app).$("h2")).toHaveText("Zobrist account");
        await expect(
          zobrist(app).$("button=Continue with Google"),
        ).toBeDisabled();
        await expectOtherProvidersDisabled(app);
        expect(existsSync(join(profile, "browser-addresses"))).toBe(false);
      });
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it("binds one browser return to this app, exchanges with PKCE and signs out locally first", async () => {
    const work = mkdtempSync(join(tmpdir(), "zobrist-sign-in-"));
    const profile = join(work, "data", "io.github.echo8134.zobrist.nightly");
    const addresses = join(profile, "browser-addresses");
    let challenge = "";
    let exchanges = 0;
    const provider = createServer(async (request, response) => {
      const fields = JSON.parse(await text(request));
      if (
        request.method !== "POST" ||
        request.url !== "/user_management/authenticate" ||
        request.headers.cookie ||
        request.headers.authorization ||
        fields.client_id !== "client_fixture" ||
        fields.grant_type !== "authorization_code" ||
        fields.code !== "fixture" ||
        Object.keys(fields).length !== 4 ||
        typeof fields.code_verifier !== "string" ||
        createHash("sha256")
          .update(fields.code_verifier)
          .digest("base64url") !== challenge
      ) {
        response.writeHead(400).end();
        return;
      }
      exchanges++;
      const claims = {
        client_id: "client_fixture",
        sub: "user_One",
        sid: "session_One",
        exp: Math.floor(Date.now() / 1000) + 300,
      };
      const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
      response.end(
        JSON.stringify({
          user: { id: "user_One", first_name: "Alice" },
          authentication_method: "GoogleOAuth",
          access_token: `header.${payload}.signature`,
          refresh_token: "unused",
        }),
      );
    });
    try {
      provider.listen(0, "127.0.0.1");
      await once(provider, "listening");
      const address = provider.address();
      if (!address || typeof address === "string")
        throw Error("Expected a port");
      const origin = `http://127.0.0.1:${address.port}`;
      await visitPage(
        work,
        "User",
        async (app) => {
          const section = () => zobrist(app);
          const read = () =>
            existsSync(addresses) ? readFileSync(addresses, "utf8") : "";
          async function open(button: string) {
            const previous = read();
            await app.$(`button=${button}`).click();
            await app.waitUntil(() => read() !== previous);
            const url = new URL(read().slice(previous.length).trim());
            expect(url.origin).toBe(origin);
            return url;
          }
          async function start() {
            const url = await open("Continue with Google");
            expect(url.pathname).toBe("/user_management/authorize");
            const params = url.searchParams;
            expect(params.get("provider")).toBe("GoogleOAuth");
            expect(params.get("code_challenge_method")).toBe("S256");
            challenge = params.get("code_challenge") ?? "";
            const state = params.get("state");
            const callback = params.get("redirect_uri");
            expect(state).toMatch(/^[\w-]{43}$/);
            expect(callback).toMatch(
              /^http:\/\/127\.0\.0\.1:\d+\/desktop\/callback$/,
            );
            return { state, callback };
          }
          await expect(
            section().$("button=Continue with Google"),
          ).toBeEnabled();
          await expectOtherProvidersDisabled(app);
          await expect(section()).toHaveText(
            expect.stringContaining(
              "Continue with Google to sign in or create an account.",
            ),
          );
          await expect(section()).toHaveText(
            expect.stringMatching(/beta access/i),
          );
          const first = await start();
          await section().$("button=Cancel").click();
          await expect(section().$('[role="status"]')).toHaveText("Signed out");
          const second = await start();
          expect(
            (
              await fetch(
                `${second.callback}?state=${first.state}&code=fixture`,
              )
            ).status,
          ).toBe(400);
          await fetch(
            `${second.callback}?state=${second.state}&error=access_denied`,
          );
          await expect(section().$('[role="alert"]')).toHaveText(
            "Sign-in cancelled.",
          );
          expect(exchanges).toBe(0);
          const third = await start();
          await app.$("nav").$("aria/Files").click();
          const reply = await fetch(
            `${third.callback}?state=${third.state}&code=fixture`,
          );
          expect(reply.headers.get("cache-control")).toBe("no-store");
          expect(await reply.text()).toBe(
            "Signed in. You can close this tab and return to Zobrist.",
          );
          expect(exchanges).toBe(1);
          await app.$("nav").$("aria/User").click();
          await expect(section().$('[role="status"]')).toHaveText(
            "Signed in as Alice",
          );
          await expect(app.$("button=Connect")).toBeDisplayed();
          const logout = await open("Sign out");
          expect(logout.pathname).toBe("/user_management/sessions/logout");
          expect(logout.searchParams.get("session_id")).toBe("session_One");
          const destination = logout.searchParams.get("return_to") ?? "";
          expect(destination).toMatch(
            /^http:\/\/127\.0\.0\.1:\d+\/desktop\/signed-out$/,
          );
          await expect(section().$('[role="status"]')).toHaveText(
            "Signed out here. Waiting for WorkOS…",
          );
          await fetch(destination);
          await expect(app.$("button=Continue with Google")).toBeDisplayed();
          expect(existsSync(join(profile, "accounts.json"))).toBe(false);
        },
        { ZOBRIST_TEST_WORKOS_PORT: String(address.port) },
      );
    } finally {
      provider.close();
      rmSync(work, { recursive: true, force: true });
    }
  });
});
