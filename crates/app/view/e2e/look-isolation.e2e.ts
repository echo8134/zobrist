import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "@wdio/globals";
import { accountServer, browserAddress } from "./account-server";
import { visitPage } from "./desktop-session";

describe("test build", () => {
  it("leaves the installed app alone", async () => {
    const work = mkdtempSync(join(tmpdir(), "zobrist-isolated-"));
    const installed = join(work, "data", "io.github.echo8134.zobrist.nightly");
    const own = join(work, "data", "io.github.echo8134.zobrist-test.sign-in.nightly");
    mkdirSync(installed, { recursive: true });
    mkdirSync(own, { recursive: true });
    const kept = '{"lichess":{"id":"real","username":"Real","token":"real-token","studyRead":true}}';
    writeFileSync(join(installed, "accounts.json"), kept, { mode: 0o600 });
    let origin = "";
    const account = accountServer(() => origin, "code");
    const server = createServer(async (q, r) => {
      if (!(await account.handle(q, r))) r.writeHead(400).end();
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address() as { port: number };
    origin = `http://127.0.0.1:${port}`;
    await visitPage(work, "User", async (app) => {
      await expect(app.$("button=Connect")).toBeEnabled();
      const { searchParams } = await browserAddress(app, installed, () => app.$("button=Sign in with email").click());
      expect(searchParams.get("provider")).toBe("authkit");
      account.expectChallenge(searchParams.get("code_challenge") ?? "");
      await fetch(`${searchParams.get("redirect_uri")}?state=${searchParams.get("state")}&code=fixture`);
      await app.$("input").waitForDisplayed();
      await app.saveScreenshot("/tmp/look/iso-code.png");
      await app.$("input").setValue("123456");
      await app.$("button=Continue").click();
      await expect(app.$('section[aria-labelledby="zobrist-account"] [role="status"]')).toHaveText(expect.stringContaining("Signed in as"));
      await app.saveScreenshot("/tmp/look/iso-in.png");
    }, { ZOBRIST_TEST_ACCOUNT_PORT: String(port) });
    server.close();
    expect(readFileSync(join(installed, "accounts.json"), "utf8")).toBe(kept);
    console.log("installed", readdirSync(installed).join(","), "own", readdirSync(own).join(","));
    expect(readdirSync(installed).sort()).toEqual(["accounts.json", "browser-addresses"]);
    expect(readFileSync(join(own, "accounts.json"), "utf8")).not.toContain("real-token");
    expect(existsSync(own)).toBe(true);
  }).timeout(60000);
});
