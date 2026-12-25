import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { visitPage } from "./desktop-session";
import { exportOrigin, signInAs } from "./game-export";

const out = process.env["OUT"] ?? "/tmp/try";
async function shoot(app: WebdriverIO.Browser, name: string) {
  for (const width of [1280, 420]) {
    await app.setWindowSize(width, 800);
    for (const theme of ["light", "dark"]) {
      await app.execute(`document.documentElement.dataset.theme = "${theme}"`);
      await app.pause(300);
      await app.saveScreenshot(`${out}/${name}-${width}-${theme}.png`);
    }
  }
  await app.setWindowSize(1280, 800);
}
describe("look", () => {
  it("signed out and in", async () => {
    const work = mkdtempSync(join(tmpdir(), "zobrist-look-"));
    const provider = createServer(async (request, response) => {
      await text(request);
      const payload = Buffer.from(
        JSON.stringify({
          client_id: "client_fixture",
          sub: "user_One",
          sid: "session_One",
          exp: Math.floor(Date.now() / 1000) + 300,
        }),
      ).toString("base64url");
      response.end(
        JSON.stringify({
          user: { id: "user_One", first_name: "Alice" },
          authentication_method: "GoogleOAuth",
          access_token: `header.${payload}.signature`,
          refresh_token: "unused",
        }),
      );
    });
    provider.listen(0, "127.0.0.1");
    await once(provider, "listening");
    const { port } = provider.address() as { port: number };
    const file = join(
      work,
      "data",
      "io.github.echo8134.zobrist.nightly",
      "browser-addresses",
    );
    await visitPage(
      work,
      "User",
      async (app) => {
        await app.$("button=Connect").waitForEnabled();
        await shoot(app, "out");
        await app.$("button=Sign in with Google").click();
        await app.waitUntil(() => existsSync(file));
        await shoot(app, "waiting");
        const p = new URL(readFileSync(file, "utf8").trim()).searchParams;
        await fetch(
          `${p.get("redirect_uri")}?state=${p.get("state")}&code=fixture`,
        );
        await app.$("button=Sign out").waitForDisplayed();
        await signInAs("RookExample");
        await app.$("button=Connect").click();
        await app.waitUntil(
          () => readFileSync(file, "utf8").trim().split("\n").length === 2,
        );
        await shoot(app, "lichess-waiting");
        const q = new URL(
          readFileSync(file, "utf8").trim().split("\n")[1] ?? "",
        ).searchParams;
        await fetch(
          `${q.get("redirect_uri")}?state=${q.get("state")}&code=fixture-only-code`,
        );
        await app.waitUntil(async () =>
          (await app.$("main:not([hidden])").getText()).includes("RookExample"),
        );
        await app.$("nav").$("aria/User").click();
        await shoot(app, "in");
        const summary = app.$("main:not([hidden]) summary");
        if (await summary.isExisting()) {
          await summary.click();
          await shoot(app, "in-open");
        }
      },
      {
        ZOBRIST_TEST_WORKOS_PORT: String(port),
        ZOBRIST_TEST_EXPORT_PORT: exportOrigin().port,
      },
    );
    provider.close();
  }).timeout(120000);
});
