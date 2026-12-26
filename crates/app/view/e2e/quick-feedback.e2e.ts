import { readFileSync } from "node:fs";
import { browser, expect } from "@wdio/globals";
import { openFeedbackPageFromBox } from "./desktop-session";
import { nativeKey } from "./native-key";

const version = /\[workspace\.package\][^[]*?^version = "([^"]+)"$/m.exec(
  readFileSync(new URL("../../../../Cargo.toml", import.meta.url), "utf8"),
)?.[1];

const entry = (name: string) => browser.$("nav").$(`aria/${name}`);
const box = () => browser.$('[role="dialog"]:not([hidden])');
const inBox = (control: string) => box().$(control);
const text = () => inBox('textarea[aria-label="Your feedback"]');
const status = () => inBox('[role="status"]');
const choice = (name: string) =>
  inBox(`//label[normalize-space(.)="${name}"]/../input`);

async function pressEnterOn(control: ReturnType<typeof inBox>) {
  await browser.execute("arguments[0].focus()", await control.getElement());
  await expect(control).toBeFocused();
  nativeKey("enter");
}

// WebKit lets a page write to the clipboard only after a real key or click.
async function copy() {
  await expect(inBox("button=Copy")).toBeEnabled();
  await pressEnterOn(inBox("button=Copy"));
  await expect(status()).toHaveText(
    "Thank you! It is on your clipboard. Paste it where you want to share it.",
  );
}

/** Closing after a copy empties the box, so the pasted text is all it then holds. */
async function expectCopied(report: string) {
  nativeKey("escape");
  await expect(box()).not.toExist();
  await entry("Feedback").click();
  await expect(text()).toHaveValue("");
  await expect(text()).toBeFocused();
  nativeKey("paste");
  await expect(text()).toHaveValue(report);
  await text().setValue("");
  nativeKey("escape");
  await expect(box()).not.toExist();
}

describe("quick feedback", () => {
  it("copies a sentence from a box beside the sidebar, with the board still in view", async () => {
    await browser.$("header").$("aria/New board").click();
    await expect(browser.$("main[data-game] cg-board")).toBeDisplayed();
    await entry("Feedback").click();
    await expect(text()).toBeFocused();
    await expect(browser.$("main[data-game] cg-board")).toBeDisplayed();
    await expect(entry("Feedback")).toHaveAttribute("aria-expanded", "true");
    expect(
      await browser.execute(`
        const bar = document.querySelector("nav").getBoundingClientRect();
        const box = document.querySelector('[role="dialog"]').getBoundingClientRect();
        return [box.left - bar.right, innerHeight - box.bottom];
      `),
    ).toEqual([8, 8]);
    await expect(inBox("button=Copy")).toBeDisabled();

    await inBox("button=It's broken").click();
    await expect(inBox("button=Copy")).toBeDisabled();
    await text().setValue("The arrow keys stop working.");
    await copy();
    await expectCopied(
      `It's broken\n\nThe arrow keys stop working.\n\nPage: Board\nApp: Zobrist desktop ${version}, Linux`,
    );
  });

  it("adds what the player ticks, and keeps an unfinished text on another page", async () => {
    await entry("Settings").click();
    await entry("Files").click();
    await entry("Feedback").click();
    await text().setValue("Bigger buttons, please.");
    await inBox("button=Add more").click();
    await expect(choice("The page I am on")).toBeSelected();
    await expect(choice("App version and system")).toBeSelected();
    await expect(choice("My last steps")).not.toBeSelected();
    await expect(inBox("p=Files")).toBeDisplayed();

    await entry("Settings").click();
    await expect(browser.$("main:not([hidden]) h1")).toHaveText("Settings");
    await expect(inBox("p=Settings")).toBeDisplayed();
    await expect(text()).toHaveValue("Bigger buttons, please.");
    await browser.execute("arguments[0].focus()", await text().getElement());
    nativeKey("escape");
    await expect(entry("Feedback")).toBeFocused();
    await expect(entry("Feedback")).toHaveAttribute("aria-expanded", "false");
    await entry("Feedback").click();
    await expect(text()).toHaveValue("Bigger buttons, please.");

    await choice("The page I am on").click();
    await choice("App version and system").click();
    await choice("My last steps").click();
    const steps = await inBox("p*=Opened Settings").getText();
    expect(steps).toMatch(/Opened Settings, Opened Files, Opened Settings$/);
    await copy();
    await expectCopied(`Bigger buttons, please.\n\nLast steps: ${steps}`);
  });

  it("leads to the full page, and the entry does so itself while steps are recorded", async () => {
    await entry("Feedback").click();
    await openFeedbackPageFromBox(browser);
    const page = browser.$("main:not([hidden])");
    await expect(page.$("h1")).toHaveText("Feedback");
    await expect(entry("Feedback")).toHaveAttribute("aria-expanded", "false");
    await page.$("button=Record steps").click();
    await entry("Files").click();
    await entry("Feedback").click();
    await expect(page.$("button=Stop recording")).toBeDisplayed();
    await page.$("button=Stop recording").click();
    await expect(entry("Feedback")).toHaveAttribute("aria-haspopup", "dialog");
  });

  it("selects the text to copy by hand when the clipboard refuses", async () => {
    await entry("Feedback").click();
    await text().setValue("Example.");
    await browser.execute(`
      Object.defineProperty(navigator.clipboard, "write", {
        configurable: true,
        value: () => Promise.reject(new DOMException("Denied", "NotAllowedError")),
      });
    `);
    try {
      await pressEnterOn(inBox("button=Copy"));
      await expect(inBox('[role="alert"]')).toBeDisplayed();
      await expect(inBox("textarea[readonly]")).toBeFocused();
      expect(
        await browser.execute("return getSelection().toString()"),
      ).toContain("Example.");
    } finally {
      await browser.execute("delete navigator.clipboard.write");
    }
    await text().setValue("Another example.");
    await expect(inBox('[role="alert"]')).not.toExist();
  });
});
