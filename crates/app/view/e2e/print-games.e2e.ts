import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "@wdio/globals";
import { shareCollections, table } from "./collection-games";
import { visitPage } from "./desktop-session";
import { answerNextPicker, importPgn } from "./file-picker";
import { expectFilePickerReady } from "./library";

describe("printing games", () => {
  const onCollection = shareCollections(false);

  async function openPrintWindow(app: WebdriverIO.Browser) {
    const row = (number: number) =>
      app.$(`${table} tbody tr:nth-child(${number})`);
    const fire = async (number: number, type: string, held: object = {}) =>
      app.execute(
        `arguments[0].dispatchEvent(new MouseEvent(arguments[1], { bubbles: true, cancelable: true, ...arguments[2] }))`,
        await row(number).getElement(),
        type,
        held,
      );
    await fire(1, "click");
    await expect(row(1)).toHaveAttribute("aria-selected", "true");
    await fire(2, "click", { shiftKey: true });
    await expect(row(2)).toHaveAttribute("aria-selected", "true");
    await fire(2, "contextmenu", { clientX: 300, clientY: 300 });
    await app
      .$('[role="menuitem"][aria-label="Print selected games…"]')
      .click();
    const window = app.$("dialog:modal");
    await expect(window.$("h2")).toHaveText("Print 2 games");
    await window.$("article").waitForDisplayed();
    return window;
  }

  /** The lines of each page, one below the other. */
  async function printed(app: WebdriverIO.Browser) {
    const pages = await app.execute(
      `return Array.from(document.querySelectorAll("dialog article"), (page) =>
         Array.from(page.querySelectorAll("[data-kind]"), (line) => line.textContent)
           .join("\\n")).join("\\f")`,
    );
    return String(pages)
      .split("\f")
      .map((page) => page.split("\n"));
  }
  const both = [
    "Ada – Ben 1–0",
    "Harbor Open · 2024.03.01",
    "1.\u00a0e4 e5 1–0",
    "Cora – Ada 0–1",
    "Harbor Open · 2025.03.02",
    "1.\u00a0d4 d5 Main reply.",
    "[1...\u00a0Nf6]",
    "2.\u00a0c4 0–1",
  ];

  it("shows the selected games on pages that follow the settings", async () => {
    await onCollection(async (app) => {
      const window = await openPrintWindow(app);
      expect(await printed(app)).toEqual([both]);

      await window.$("aria/Start each game on a new page").click();
      await app.waitUntil(async () => (await printed(app)).length === 2);
      expect(await printed(app)).toEqual([both.slice(0, 3), both.slice(3)]);

      await window.$('[role="tab"]=Text').click();
      await window.$("aria/Comments").click();
      await window.$("aria/Variations").click();
      await app.waitUntil(async () => (await printed(app))[1]?.length === 3);
      expect((await printed(app))[1]).toEqual([
        "Cora – Ada 0–1",
        "Harbor Open · 2025.03.02",
        "1.\u00a0d4 d5 2.\u00a0c4 0–1",
      ]);

      // WebDriver cannot drive the print dialog of the system.
      await answerNextPicker("PrintPages", null, app);
      await window.$("button=Print…").click();
      await app.waitUntil(() =>
        app.execute<boolean, []>("return Boolean(window.pickerRequest)"),
      );
      expect(await app.execute("return window.pickerRequest")).toEqual({
        type: "PrintPages",
        paper: "A4",
      });

      await window.$("aria/Close print window").click();
      await expect(app.$("dialog:modal")).not.toExist();
      await openPrintWindow(app);
      expect(await printed(app)).toHaveLength(2);
    });
  });

  it("breaks a word that is wider than its column", async () => {
    const work = mkdtempSync(join(tmpdir(), "zobrist-print-"));
    const pgn = join(work, "Wide.pgn");
    const event = "W".repeat(40);
    writeFileSync(pgn, `[White "Ada"]\n[Event "${event}"]\n\n1. e4 *\n`);
    await visitPage(work, "Files", async (app) => {
      await expectFilePickerReady(app);
      await importPgn(app, pgn, join(work, "Wide.zobrist"));
      const row = app.$(`${table} tbody tr`);
      await row.waitForDisplayed();
      await app.execute(
        `arguments[0].dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 300, clientY: 300 }))`,
        await row.getElement(),
      );
      await app.$('[role="menuitem"][aria-label="Print game…"]').click();
      const window = app.$("dialog:modal");
      await window.$("article").waitForDisplayed();
      for (const [label, value] of [
        ["Paper", "A5"],
        ["Margins", "Wide"],
      ])
        await app.execute(
          `const select = arguments[0];
           select.value = arguments[1];
           select.dispatchEvent(new Event("change", { bubbles: true }));`,
          await window.$(`label*=${label}`).$("select").getElement(),
          value,
        );
      // The next column of this page starts after 52 mm, which is 196 pixels.
      await app.waitUntil(
        async () =>
          String(
            await app.execute(
              `return Array.from(document.querySelectorAll('dialog article [data-kind="event"]'), (line) => line.scrollWidth < 196).join()`,
            ),
          ) === "true,true,true",
      );
      expect(
        await app.execute(
          `return Array.from(document.querySelectorAll('dialog article [data-kind="event"]'), (line) => line.textContent).join("")`,
        ),
      ).toBe(event);
    });
  });
});
