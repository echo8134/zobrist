import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { browser, expect } from "@wdio/globals";
import { chooseBoardTool, play, showBoardPane } from "./board";
import { withDesktopApp } from "./desktop-session";
import { openEngines } from "./engine-session";
import { pick } from "./file-picker";

const screenshots = fileURLToPath(
  new URL("../../../../target/e2e", import.meta.url),
);
const matePosition = "8/8/8/8/8/5kq1/8/7K b - - 0 1";

async function expectExit(pid: number) {
  await browser.waitUntil(
    () => {
      try {
        process.kill(pid, 0);
        return false;
      } catch (error) {
        if (
          error instanceof Error &&
          "code" in error &&
          error.code === "ESRCH"
        ) {
          return true;
        }
        throw error;
      }
    },
    { timeoutMsg: `The engine process ${pid} still exists` },
  );
}

describe("the default engine on the board", () => {
  it("starts with the pane and follows the chosen number of lines", async function () {
    this.timeout(60_000);
    const work = mkdtempSync(join(tmpdir(), "zobrist-engine-lines-"));
    const program = join(work, "five-lines");
    try {
      copyFileSync(new URL("./analysis-engine.sh", import.meta.url), program);
      chmodSync(program, 0o700);
      await openEngines(work, async (session) => {
        await pick("Engine", program, session);
        await expect(session.$("main li").$("span=Default")).toBeDisplayed();
        const newBoard = session.$("header").$("aria/New board");
        await newBoard.click();
        writeFileSync(`${program}.hold`, "");
        await showBoardPane("Engines", session);
        const analysis = session.$('section[aria-label="Engine analysis"]');
        const count = analysis.$(
          'header [aria-label="Fewer lines"] + output:has(+ [aria-label="More lines"])',
        );
        const more = analysis.$("aria/More lines");
        const fewer = analysis.$("aria/Fewer lines");
        const lines = () => analysis.$$("ol li");
        await expect(analysis.$("p")).toHaveText("Analysing…");
        await expect(analysis.$("aria/Stop engine")).toBeDisplayed();
        rmSync(`${program}.hold`);
        await expect(lines()).toBeElementsArrayOfSize(2);
        await expect(count).toHaveText("2");
        await expect(fewer).toBeEnabled();
        await more.click();
        await expect(count).toHaveText("3");
        await expect(lines()).toBeElementsArrayOfSize(3);
        await more.click();
        await more.click();
        await expect(count).toHaveText("5");
        await expect(lines()).toBeElementsArrayOfSize(5);
        await expect(more).not.toBeEnabled();
        for (let click = 0; click < 4; click++) await fewer.click();
        await expect(count).toHaveText("1");
        await expect(lines()).toBeElementsArrayOfSize(1);
        await expect(fewer).not.toBeEnabled();

        await play(session, "e2", "e4", "e4");
        await expect(analysis.$("li span")).toHaveText("1... c5 2. Nf3");
        await expect(count).toHaveText("1");
        await expect(lines()).toBeElementsArrayOfSize(1);
        expect(
          readFileSync(`${program}.commands`, "utf8").match(/^uci$/gm),
        ).toHaveLength(1);
        await chooseBoardTool("View", "Engines", session);
        await expect(analysis).not.toExist();
        await showBoardPane("Engines", session);
        await expect(count).toHaveText("1");
        await expect(analysis.$("li span")).toHaveText("1... c5 2. Nf3");
        await analysis.$("aria/Stop engine").click();
        await expect(analysis.$("aria/Start engine")).toBeEnabled();
        await expect(lines()).toBeElementsArrayOfSize(0);
        await analysis.$("aria/Start engine").click();
        await expect(analysis.$("li span")).toHaveText("1... c5 2. Nf3");
        await expect(lines()).toBeElementsArrayOfSize(1);
        await newBoard.click();
        await expect(analysis.$("li span")).toHaveText("1. e4 e5");
        await expect(count).toHaveText("1");
        await expect(lines()).toBeElementsArrayOfSize(1);

        await more.click();
        await more.click();
        await expect(lines()).toBeElementsArrayOfSize(3);
        const limited = join(work, "two-lines");
        copyFileSync(program, limited);
        const enginesPage = session.$("nav").$("aria/Engines");
        async function useOtherEngine(name: string) {
          await session.$("main").$("button=Make default").click();
          await session.waitUntil(
            async () => (await session.$("main li strong").getText()) === name,
          );
          await session
            .$("header [role=tablist] > :last-child [role=tab]")
            .click();
        }
        await enginesPage.click();
        await pick("Engine", limited, session);
        await useOtherEngine("two-lines");
        await expect(count).toHaveText("2");
        await expect(lines()).toBeElementsArrayOfSize(2);
        await expect(more).not.toBeEnabled();
        await enginesPage.click();
        await useOtherEngine("five-lines");
        await expect(analysis.$("li span")).toHaveText("1. e4 e5");
        expect(await count.getText()).toBe("3");
        await expect(lines()).toBeElementsArrayOfSize(3);
        await enginesPage.click();
        await useOtherEngine("two-lines");
        await expect(lines()).toBeElementsArrayOfSize(2);
        await fewer.click();
        await expect(count).toHaveText("1");
        await more.click();
        await expect(count).toHaveText("2");
        await expect(lines()).toBeElementsArrayOfSize(2);
        await expect(more).not.toBeEnabled();
      });
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it("follows the position until stopped and exits when its board closes", async function () {
    this.timeout(60_000);
    mkdirSync(screenshots, { recursive: true });
    const work = mkdtempSync(join(screenshots, "analysis-"));
    const two = join(work, "two-lines");
    const one = join(work, "single-line");
    try {
      for (const executable of [two, one]) {
        copyFileSync(
          new URL("./analysis-engine.sh", import.meta.url),
          executable,
        );
        chmodSync(executable, 0o700);
      }
      await withDesktopApp(join(work, "data"), async (session) => {
        const panel = () => session.$('section[aria-label="Engine analysis"]');
        const control = (name: string) => panel().$(`aria/${name}`);
        const named = (name: string) => session.$("main").$(`aria/${name}`);
        const rows = () => panel().$$("ol li");

        async function expectLines(expected: [string, string][]) {
          await expect(rows()).toBeElementsArrayOfSize(expected.length);
          for (const [index, [score, moves]] of expected.entries()) {
            const row = panel().$(`ol li:nth-child(${index + 1})`);
            await expect(row.$("strong")).toHaveText(score);
            await expect(row.$("span")).toHaveText(moves);
          }
        }

        async function clickSquare(square: string) {
          const board = session.$("main cg-board");
          const side = (await board.getSize("width")) / 8;
          await board.click({
            x: ("abcdefgh".indexOf(square.charAt(0)) - 3.5) * side,
            y: (4.5 - Number(square.charAt(1))) * side,
          });
        }

        await session.$("header").$("aria/New board").click();
        await showBoardPane("Engines", session);
        await expect(panel().$('[role="alert"]')).toHaveText(
          "Choose a default engine on the Engines page.",
        );
        await expect(control("Start engine")).toBeEnabled();
        await session.$("nav").$("aria/Engines").click();
        await pick("Engine", two, session);
        await expect(session.$("main li").$("span=Default")).toBeDisplayed();
        expect(existsSync(`${two}.pid`)).toBe(false);
        await session.$("header [role=tab]").click();
        await expect(control("Stop engine")).toBeEnabled();
        const opening: [string, string][] = [
          ["+0.34", "1. e4 e5"],
          ["+0.12", "1. d4 d5"],
        ];
        await expectLines(opening);
        await expect(named("Save")).not.toBeEnabled();
        await expect(
          session.$$("main aside ol li span > button"),
        ).toBeElementsArrayOfSize(0);
        const picture = await session.saveScreenshot(
          join(screenshots, "engine-analysis.png"),
        );
        expect([picture.readUInt32BE(16), picture.readUInt32BE(20)]).toEqual([
          1280, 800,
        ]);

        writeFileSync(`${two}.hold`, "");
        await clickSquare("e2");
        await clickSquare("e4");
        await expect(named("e4")).toHaveAttribute("aria-current", "true");
        await session.waitUntil(() =>
          readFileSync(`${two}.commands`, "utf8").includes(
            "position startpos moves e2e4\n",
          ),
        );
        await expectLines([]);
        rmSync(`${two}.hold`);
        await expectLines([["−0.27", "1... c5 2. Nf3"]]);
        await session.keys("ArrowLeft");
        await expectLines(opening);
        await session.keys("ArrowRight");
        await expectLines([["−0.27", "1... c5 2. Nf3"]]);
        const twoPid = Number(readFileSync(`${two}.pid`, "utf8"));
        await control("Stop engine").click();
        await expect(control("Start engine")).toBeEnabled();
        await expectLines([]);
        await expectExit(twoPid);
        await expect(named("e4")).toHaveAttribute("aria-current", "true");
        await expect(named("Save")).toBeEnabled();
        await clickSquare("e7");
        await clickSquare("e5");
        await expect(named("e5")).toHaveAttribute("aria-current", "true");
        await expect(control("Start engine")).toBeEnabled();
        await expectLines([]);
        expect(
          readFileSync(`${two}.commands`, "utf8")
            .split("\n")
            .filter((line) => line === "uci"),
        ).toHaveLength(1);

        await session.$("nav").$("aria/Engines").click();
        await pick("Engine", one, session);
        await session.$("main").$("button=Make default").click();
        await session.waitUntil(
          async () =>
            (await session.$("main li strong").getText()) === "single-line",
        );
        await session.$("header").$("aria/New board").click();
        await expectLines([["+0.34", "1. e4 e5"]]);
        await chooseBoardTool("Edit", "Set up position…", session);
        await named("FEN").setValue(matePosition);
        await expect(named("Black")).toBeSelected();
        await named("Use position").click();
        await expectLines([["Black mates in 1", "1... Qg2#"]]);
        const onePid = Number(readFileSync(`${one}.pid`, "utf8"));
        await session
          .$("header [role=tab][aria-selected=true] + button")
          .click();
        await session.$("header").$("button=Close").click();
        await expectExit(onePid);
        await session.waitUntil(() =>
          readFileSync(`${one}.commands`, "utf8").includes(
            "position startpos moves e2e4 e7e5\n",
          ),
        );
      });
      await expectExit(Number(readFileSync(`${one}.pid`, "utf8")));
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  const departures: [
    string,
    (session: WebdriverIO.Browser) => Promise<unknown>,
  ][] = [
    [
      "switches off the engine pane",
      async (session) => {
        await chooseBoardTool("View", "Engines", session);
        await expect(
          session.$('section[aria-label="Engine analysis"]'),
        ).not.toExist();
      },
    ],
    [
      "opens another page",
      (session) => session.$("nav").$("aria/Home").click(),
    ],
    [
      "switches board tabs",
      (session) => session.$("header [role=tab][aria-selected=false]").click(),
    ],
    [
      "quits the app",
      (session) => {
        // Session cleanup cannot reconnect after the app's embedded driver exits.
        session.options.connectionRetryCount = 0;
        return expect(session.closeWindow()).rejects.toThrow(
          "All window handles were removed",
        );
      },
    ],
  ];
  for (const [description, leave] of departures) {
    it(`reaps the running engine when the player ${description}`, async () => {
      const work = mkdtempSync(join(tmpdir(), "zobrist-engine-exit-"));
      const program = join(work, "single-line");
      try {
        copyFileSync(new URL("./analysis-engine.sh", import.meta.url), program);
        chmodSync(program, 0o700);
        await openEngines(work, async (session) => {
          await pick("Engine", program, session);
          await expect(session.$("main li").$("span=Default")).toBeDisplayed();
          const newBoard = session.$("header").$("aria/New board");
          await newBoard.click();
          await newBoard.click();
          await expect(session.$$("header [role=tab]")).toBeElementsArrayOfSize(
            2,
          );
          await showBoardPane("Engines", session);
          const analysis = session.$('section[aria-label="Engine analysis"]');
          await expect(analysis.$("li span")).toHaveText("1. e4 e5");

          const pid = Number(readFileSync(`${program}.pid`, "utf8"));
          await leave(session);
          await expectExit(pid);
          expect(readFileSync(`${program}.${pid}.commands`, "utf8")).toMatch(
            /\nquit\n$/,
          );
          if (description !== "switches board tabs") {
            expect(readFileSync(`${program}.commands`, "utf8")).toMatch(
              /\nquit\n$/,
            );
          }
        });
      } finally {
        rmSync(work, { recursive: true, force: true });
      }
    });
  }
});
