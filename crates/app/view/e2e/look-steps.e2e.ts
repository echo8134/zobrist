import { once } from "node:events";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { accountServer, browserAddress } from "./account-server";
import { visitPage } from "./desktop-session";

describe("shots", () => {
  for (const step of ["code", "setUp", undefined] as const)
    it(step ?? "signed in", async () => {
      const work = mkdtempSync(join(tmpdir(), "zobrist-shots-"));
      let origin = "";
      const account = accountServer(() => origin, step);
      const server = createServer(async (q, r) => {
        if (!(await account.handle(q, r))) r.writeHead(400).end();
      });
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const address = server.address() as { port: number };
      origin = `http://127.0.0.1:${address.port}`;
      await visitPage(
        work,
        "User",
        async (app) => {
          const { searchParams } = await browserAddress(app, join(work, "data", "io.github.echo8134.zobrist.nightly"), () =>
            app.$("button=Sign in with Google").click(),
          );
          account.expectChallenge(searchParams.get("code_challenge") ?? "");
          await fetch(
            `${searchParams.get("redirect_uri")}?state=${searchParams.get("state")}&code=fixture`,
          );
          await app.$("button=Sign out").waitForDisplayed();
          for (const theme of ["light", "dark"]) {
            await app.execute(`document.documentElement.dataset.theme = "${theme}"`);
            await app.pause(400);
            await app.saveScreenshot(`/tmp/look/after/step-${step}-${theme}.png`);
          }
        },
        { ZOBRIST_TEST_ACCOUNT_PORT: String(address.port) },
      );
      server.close();
    }).timeout(60000);
});
