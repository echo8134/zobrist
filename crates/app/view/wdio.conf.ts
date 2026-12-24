import { rmSync } from "node:fs";
import type { Server } from "node:http";
import { fileURLToPath } from "node:url";
import { browser } from "@wdio/globals";
import type { TauriCapabilities } from "@wdio/tauri-service";
import { startGameExports } from "./e2e/game-export";

let exportsServer: Server | undefined;

const target = fileURLToPath(new URL("../../../target", import.meta.url));

const data = `${target}/e2e/data/${process.pid}`;

// Runners that work side by side must not share the cache of the app.
const cache = `${target}/e2e/cache/${process.pid}`;

const app: TauriCapabilities = {
  browserName: "tauri",
  "tauri:options": { application: `${target}/debug/zobrist-app` },
};

export const config: WebdriverIO.Config = {
  runner: "local",
  runnerEnv: { ZOBRIST_TEST_DATA: data },
  onPrepare: async () => {
    exportsServer = await startGameExports();
  },
  // The caller provides the display. Without this line the runner would start one of its own.
  autoXvfb: false,
  specs: ["./e2e/*.e2e.ts"],
  // The service starts one app for the whole run, so the spec files use it one after the other.
  maxInstances: 1,
  // Mocha fails the spec on setup errors. WebdriverIO only logs a failed before hook.
  mochaOpts: {
    // Every check has a limit of its own, so this one only ends a test that hangs. A test that
    // needs longer takes `.timeout()` after `it()`: WebdriverIO reads the limit before it calls
    // the test, so `this.timeout()` inside the test comes too late.
    timeout: 30_000,
    rootHooks: {
      async beforeAll() {
        await browser.switchToWindow("main");
        // Reload drops dialogs, drafts and documents. Rust restores the open boards.
        await browser.execute(
          'localStorage.removeItem("zobrist.nightly.defaultLayout.v1"); document.documentElement.setAttribute("data-reloading", "");',
        );
        await browser.refresh();
        // A restored board has no section tab until the player chooses a page.
        await browser
          .$(
            'html:not([data-reloading]) header [role="tab"][aria-selected="true"]',
          )
          .waitForDisplayed();
        const boards = () => browser.$$("header [data-board-tab]");
        const discard = () =>
          browser.$(
            '//dialog[@aria-labelledby="close-message"]//button[normalize-space(.)="Discard"]',
          );
        for (let count = await boards().length; count > 0; count--) {
          await browser
            .$('header [data-board-tab] + button[aria-label^="Close "]')
            .click();
          await browser.waitUntil(
            async () =>
              (await boards().length) < count || (await discard().isExisting()),
          );
          if ((await boards().length) === count) await discard().click();
          await browser.waitUntil(
            async () => (await boards().length) === count - 1,
          );
        }
        const files = browser.$('header [role="tab"][aria-label="Files"]');
        await browser.waitUntil(
          async () =>
            (await browser.$$('header [role="tab"]').length) === 1 &&
            (await files.getAttribute("aria-selected")) === "true" &&
            !(await browser.$('dialog[open], [role="menu"]').isExisting()),
          {
            timeoutMsg:
              "Expected only the Files tab with no open dialog or menu",
          },
        );
      },
    },
  },
  onComplete: (_exitCode, _config, _capabilities, results) => {
    exportsServer?.close();
    rmSync(data, { recursive: true, force: true });
    rmSync(cache, { recursive: true, force: true });
    // WebdriverIO treats an empty shard as a successful run.
    if (results.finished === 0) throw new Error("No desktop specs ran");
  },
  framework: "mocha",
  reporters: ["spec"],
  logLevel: "warn",
  capabilities: [app],
  services: [
    [
      "@wdio/tauri-service",
      {
        // The app under test keeps its data out of the home directory.
        env: {
          ZOBRIST_TEST_PROFILE_ROOT: data,
          XDG_DATA_HOME: data,
          XDG_CACHE_HOME: cache,
        },
      },
    ],
  ],
};
