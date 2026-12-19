import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { browser, expect } from "@wdio/globals";
import { pick } from "./file-picker";

const screenshots = fileURLToPath(
  new URL("../../../../target/e2e", import.meta.url),
);
const { ZOBRIST_TEST_DATA: data } = process.env;
if (!data) throw new Error("The window test needs its own data directory.");
const directory = join(data, "io.github.echo8134.zobrist.nightly");
const engines = join(directory, "engines.json");
const accounts = join(directory, "accounts.json");
const broken = Buffer.from("{broken");
const accountMessage = `Could not read the account list at ${accounts}. Your PGN files and online accounts are untouched. Restore the list from a backup or move it aside, then reopen User.`;
const alert = () => browser.$('main:not([hidden]) [role="alert"]');

async function screenshot(name: string) {
  const picture = await browser.saveScreenshot(join(screenshots, name));
  expect([picture.readUInt32BE(16), picture.readUInt32BE(20)]).toEqual([
    1280, 800,
  ]);
}

describe("damaged local lists", () => {
  beforeEach(async () => {
    await browser.$("nav").$("aria/Files").click();
    mkdirSync(directory, { recursive: true });
  });

  after(() => {
    rmSync(engines, { force: true });
    rmSync(accounts, { force: true });
  });

  it("shows how to recover the engine list and preserves it when adding an engine", async () => {
    writeFileSync(engines, broken);
    const message = `Could not read the engine list at ${engines}. Your engine programs are untouched. Restore the list from a backup or move it aside, then reopen Engines.`;
    await browser.$("nav").$("aria/Engines").click();
    await expect(alert()).toHaveText(message);
    await pick("Engine", process.execPath);
    await expect(browser.$("aria/Add engine…")).toBeEnabled();
    await expect(alert()).toHaveText(message);
    expect(readFileSync(engines)).toEqual(broken);
    await screenshot("damaged-engines.png");
  });

  it("shows how to recover the account list on opening User and keeps Connect disabled", async () => {
    writeFileSync(accounts, broken);
    await browser.$("nav").$("aria/User").click();
    await expect(alert()).toBeDisplayed();
    await expect(alert()).toHaveText(accountMessage);
    await screenshot("damaged-accounts.png");
    await expect(browser.$("button=Connect")).toBeDisabled();
    expect(readFileSync(accounts)).toEqual(broken);
  });

  it("preserves an account list damaged while User is open", async () => {
    writeFileSync(accounts, '{"lichessUsername":"OldName"}');
    await browser.$("nav").$("aria/User").click();
    const connect = browser.$("button=Connect");
    await expect(connect).toBeEnabled();
    await expect(browser.$("main:not([hidden])")).not.toHaveText(
      expect.stringContaining("OldName"),
    );
    writeFileSync(accounts, broken);
    await connect.click();
    await expect(
      browser.$("main:not([hidden])").$("button=Cancel"),
    ).not.toExist();
    expect(readFileSync(accounts)).toEqual(broken);
    await expect(alert()).toHaveText(accountMessage);
  });
});
