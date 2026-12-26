import { once } from "node:events";
import { mkdirSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "@wdio/globals";
import { accountServer, browserAddress } from "./account-server";
import { type Visit, withDesktopApp } from "./desktop-session";
import { nativeKey } from "./native-key";
import { nativeClick } from "./native-pointer";
import { temporaryFolder } from "./remove-folder";

const screenshots = fileURLToPath(
  new URL("../../../../target/e2e", import.meta.url),
);
const welcome = (app: WebdriverIO.Browser) =>
  app.$('//dialog[@open][.//h2[normalize-space(.)="Welcome to Zobrist"]]');

describe("the first start", () => {
  it("welcomes a new player until the tour ends, and never again", async () => {
    using work = temporaryFolder();
    const data = join(work.path, "data");
    const start = (visit: Visit) =>
      withDesktopApp(data, visit, {}, "close window", "new");
    mkdirSync(screenshots, { recursive: true });

    await start(async (app) => {
      await expect(welcome(app)).toBeDisplayed();
      await expect(welcome(app)).toHaveText(
        expect.stringContaining(
          "Your games, databases and engines work on this computer, also without internet.",
        ),
      );
      await app.saveScreenshot(join(screenshots, "welcome.png"));
      await welcome(app).$("button=Start the tour").click();
      await expect(app.$("h2=Files is where you start")).toBeDisplayed();
      for (let step = 1; step < 4; step += 1) nativeKey("right");
      await expect(app.$("h2=Play through a game")).toBeDisplayed();
      await expect(app.$("header [data-board-tab]")).toBeDisplayed();
    });

    // The player closed the app during the tour, and the sample game is gone.
    await start(async (app) => {
      await expect(welcome(app)).toBeDisplayed();
      await expect(app.$("header [data-board-tab]")).not.toExist();
      nativeKey("escape");
      await expect(app.$("dialog[open]")).not.toExist();
      await expect(app.$("main[data-files]:not([hidden])")).toBeDisplayed();
    });

    await start(async (app) => {
      // The answer about the welcome comes after the boards, so a board shows that it is there.
      await app.$("header").$("aria/New board").click();
      await expect(app.$("main[data-game]")).toBeDisplayed();
      await expect(app.$("dialog[open]")).not.toExist();
      await app.$('header button[aria-label="Application menu"]').click();
      await app.$('[role="menuitem"][aria-label="Guided tour"]').click();
      await expect(app.$("dialog[open]").$("h2")).toHaveText("Guided tour");
    });
  }).timeout(60_000);

  it("offers the sign-in where it works, and goes on without one or after it", async () => {
    using work = temporaryFolder();
    let origin = "";
    const account = accountServer(() => origin);
    const provider = createServer(async (request, response) => {
      if (!(await account.handle(request, response)))
        response.writeHead(400).end();
    });
    provider.listen(0, "127.0.0.1");
    await once(provider, "listening");
    const address = provider.address();
    if (!address || typeof address === "string") throw Error("Expected a port");
    origin = `http://127.0.0.1:${address.port}`;
    const start = (name: string, visit: Visit) =>
      withDesktopApp(
        join(work.path, name),
        visit,
        {
          ZOBRIST_TEST_ACCOUNT_PORT: String(address.port),
          ZOBRIST_TEST_BROWSER_DIR: work.path,
        },
        "close window",
        "new",
      );
    const tour = (app: WebdriverIO.Browser) =>
      app.$('//dialog[@open][.//h2[normalize-space(.)="Guided tour"]]');
    mkdirSync(screenshots, { recursive: true });
    try {
      await start("without", async (app) => {
        await expect(welcome(app)).toBeDisplayed();
        await expect(app.$("button=Sign in")).toBeFocused();
        await app.saveScreenshot(join(screenshots, "welcome-account.png"));
        nativeKey("tab");
        nativeKey("enter");
        await expect(tour(app)).toBeDisplayed();
        await expect(welcome(app)).not.toExist();
      });
      await start("without", async (app) => {
        await expect(app.$("button=Sign in")).toBeDisplayed();
        nativeKey("escape");
        await expect(app.$("dialog[open]")).not.toExist();
      });
      await start("without", async (app) => {
        // The answer about the welcome comes after the boards, so a board shows that it is there.
        await app.$("header").$("aria/New board").click();
        await expect(app.$("main[data-game]")).toBeDisplayed();
        await expect(app.$("dialog[open]")).not.toExist();
      });
      expect(account.requests).toEqual([]);

      await start("signed-in", async (app) => {
        await expect(welcome(app)).toBeDisplayed();
        await nativeClick(app, app.$("button=Sign in"));
        const google = app.$("button=Sign in with Google");
        await expect(google).toBeDisplayed();
        await expect(app.$("dialog[open]")).not.toExist();
        const { searchParams } = await browserAddress(app, work.path, () =>
          google.click(),
        );
        account.expectChallenge(searchParams.get("code_challenge") ?? "");
        const callback = new URL(searchParams.get("redirect_uri") ?? "");
        callback.searchParams.set("code", "fixture");
        callback.searchParams.set("state", searchParams.get("state") ?? "");
        await fetch(callback);
        await expect(tour(app)).toBeDisplayed();
        expect(account.isOpen()).toBe(true);
      });
    } finally {
      provider.close();
    }
  }).timeout(60_000);
});
