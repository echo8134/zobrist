import { basename } from "node:path";
import { expect } from "@wdio/globals";

export async function showBoardActions(app: WebdriverIO.Browser) {
  const actions = app.$("main:not([hidden]) > details");
  const summary = actions.$("summary=Board & PGN actions");
  await expect(summary).toBeDisplayed();
  if ((await actions.getAttribute("open")) === null) await summary.click();
  await expect(actions).toHaveAttribute("open");
}

export function documentTab(app: WebdriverIO.Browser, path: string) {
  return app.$(`header button[role="tab"][title=${JSON.stringify(path)}]`);
}

export async function showFiles(app: WebdriverIO.Browser) {
  const files = app.$("header").$("button=Files");
  await files.click();
  await expect(files).toHaveAttribute("aria-selected", "true");
  await expect(app.$("main:not([hidden]) h1")).toHaveText("Files");
}

export async function allCollections(app: WebdriverIO.Browser) {
  await showFiles(app);
  const main = app.$("main:not([hidden])");
  await expect(main.$('section[aria-label="Collections"]')).toBeDisplayed();
  await expect(
    main.$('section[aria-label="Selected collection"]'),
  ).not.toExist();
}

export async function expectSelectedCollection(
  app: WebdriverIO.Browser,
  path: string,
) {
  await expect(documentTab(app, path)).toHaveAttribute("aria-selected", "true");
  const main = app.$("main:not([hidden])");
  const details = main.$('section[aria-label="Selected collection"]');
  await expect(details.$("h2 button")).toHaveText(basename(path));
  await expect(details.$("h2 button")).toHaveAttribute("title", path);
  await expect(main.$('section[aria-label="Collections"]')).not.toExist();
}
