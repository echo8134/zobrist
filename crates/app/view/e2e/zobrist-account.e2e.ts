import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { fileURLToPath } from "node:url";
import { expect } from "@wdio/globals";
import { freePort, visitPage } from "./desktop-session";
import { nativeKey } from "./native-key";

const pictures = fileURLToPath(
  new URL("../../../../target/e2e", import.meta.url),
);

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
          zobrist(app).$("button=Sign in with Google"),
        ).toBeDisabled();
        await expectOtherProvidersDisabled(app);
        expect(existsSync(join(profile, "browser-addresses"))).toBe(false);
      });
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it("stacks Google, Apple and email at one size in both themes and starts Google from the keyboard", async () => {
    mkdirSync(pictures, { recursive: true });
    const work = mkdtempSync(join(tmpdir(), "zobrist-sign-in-layout-"));
    try {
      await visitPage(
        work,
        "User",
        async (app) => {
          const google = () => zobrist(app).$("button=Sign in with Google");
          for (const [theme, artwork] of [
            ["Dark", "google-Dark"],
            ["Light", "google-Light"],
          ] as const) {
            await app.$("nav").$("aria/Settings").click();
            await app
              .$('main[data-section="Settings"]:not([hidden])')
              .$("button=Theme")
              .click();
            await app
              .$(`//main//label[normalize-space(text())="${theme}"]/input`)
              .click();
            await app.$("nav").$("aria/User").click();
            await expect(google()).toBeDisplayed();
            await expect(google()).toBeEnabled();
            for (const width of [420, 1280]) {
              await app.setWindowSize(width, 800);
              await app.waitUntil(() =>
                app.execute<boolean, [number]>(
                  "return window.innerWidth === arguments[0]",
                  width,
                ),
              );
              const buttons = await zobrist(app)
                .$$("button")
                .map(async (button) => {
                  const { x, y } = await button.getLocation();
                  const { width, height } = await button.getSize();
                  return {
                    name: await button.getText(),
                    left: x,
                    top: y,
                    width,
                    height,
                  };
                });
              // At this size Google's artwork is neither cropped nor stretched.
              const left = buttons[0]?.left;
              expect(buttons).toEqual(
                ["Google", "Apple", "email"].map((name) => ({
                  name: `Sign in with ${name}`,
                  left,
                  top: expect.any(Number),
                  width: 198,
                  height: 44,
                })),
              );
              const [first, second, third] = buttons.map(({ top }) => top);
              expect(second).toBeGreaterThanOrEqual((first ?? 0) + 44);
              expect(third).toBeGreaterThanOrEqual((second ?? 0) + 44);
              const page = app.$('main[data-section="User"]:not([hidden])');
              const pageLeft = await page.getLocation("x");
              // Unlike the outer width, this leaves out a scrollbar.
              const room = Number(
                await app.execute(
                  "return arguments[0].clientWidth",
                  await page.getElement(),
                ),
              );
              const connect = app.$("button=Connect");
              for (const { left, width } of [
                ...buttons,
                {
                  left: await connect.getLocation("x"),
                  width: await connect.getSize("width"),
                },
              ]) {
                expect(left).toBeGreaterThanOrEqual(pageLeft);
                expect(left + width).toBeLessThanOrEqual(pageLeft + room);
              }
              expect(
                Number(
                  await app.execute(
                    "return arguments[0].scrollWidth",
                    await page.getElement(),
                  ),
                ),
              ).toBeLessThanOrEqual(room);
              expect(
                await app.execute<string, [WebdriverIO.Element]>(
                  "return getComputedStyle(arguments[0]).backgroundImage",
                  await google().getElement(),
                ),
              ).toContain(artwork);
              await app.saveScreenshot(
                join(pictures, `user-sign-in-${theme}-${width}.png`),
              );
            }
          }

          await expectOtherProvidersDisabled(app);
          await expect(app.$("button=Connect")).toBeEnabled();
          await app.execute(
            "arguments[0].focus()",
            await google().getElement(),
          );
          nativeKey("tab");
          await expect(app.$("button=Connect")).toBeFocused();
          nativeKey("shift-tab");
          await expect(google()).toBeFocused();
          nativeKey("enter");
          await expect(zobrist(app).$('[role="status"]')).toHaveText(
            "Waiting for Google in your browser",
          );
          await zobrist(app).$("button=Cancel").click();
          await expect(google()).toBeEnabled();
        },
        // Nothing asks this provider for anything before the browser returns.
        { ZOBRIST_TEST_WORKOS_PORT: String(await freePort()) },
      );
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }).timeout(60_000);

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
            const url = await open("Sign in with Google");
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
          await expect(section().$("button=Sign in with Google")).toBeEnabled();
          await expectOtherProvidersDisabled(app);
          await expect(section()).toHaveText(
            expect.stringContaining(
              "Use Google to sign in or create an account.",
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
          await expect(app.$("button=Sign in with Google")).toBeDisplayed();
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
