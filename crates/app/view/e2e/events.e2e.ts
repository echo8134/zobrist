import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "@wdio/globals";
import { visitPage } from "./desktop-session";
import { removeFolder } from "./remove-folder";

const root = fileURLToPath(new URL("../../../../", import.meta.url));

describe("Events", () => {
  it("saves a live game and its round once, then opens a past game at its last move", async () => {
    const live = {
      tour: { id: "LIVE0001", name: "Spring Open" },
      round: { id: "ROUND001", name: "Round 1", ongoing: true },
    };
    const past = {
      tour: { id: "PAST0001", name: "City Cup" },
      round: { id: "ROUND002", name: "Final", finishedAt: Date.now() - 60000 },
    };
    function game(
      event: typeof live | typeof past,
      board: string,
      white: string,
      moves: string,
    ) {
      const url = `https://lichess.org/broadcast/event/round/${event.round.id}/${board}`;
      return `[Event "Pairing"]
[Site "${url}"]
[White "${white}"]
[Black "Birch"]
[Result "${event === live ? "*" : "0-1"}"]
[BroadcastName "${event.tour.name}"]
[GameURL "${url}"]

${moves}

`;
    }
    const replies = new Map([
      [
        "/api/broadcast/top",
        JSON.stringify({
          active: [live],
          past: { currentPageResults: [past] },
        }),
      ],
      ...[live, past].map(
        ({ tour, round }) =>
          [
            `/api/broadcast/${tour.id}`,
            JSON.stringify({ tour, rounds: [round] }),
          ] as const,
      ),
      [
        "/api/broadcast/round/ROUND001.pgn",
        game(live, "BOARD001", "Ash", "1. e4 c5 *") +
          game(live, "BOARD002", "Elm", "1. d4 d5 *"),
      ],
      [
        "/api/broadcast/round/ROUND002.pgn",
        game(past, "BOARD003", "Oak", "1. f3 e5 2. g4 Qh4# 0-1"),
      ],
    ]);
    const server = createServer((request, response) => {
      const reply = replies.get(request.url ?? "");
      response.writeHead(reply ? 200 : 404).end(reply);
    });
    const work = mkdtempSync(join(tmpdir(), "zobrist-events-"));
    const database = join(work, "Tournaments.zobrist");
    const profile = join(work, "data", "io.github.echo8134.zobrist.nightly");
    const cli = join(root, "target/debug/zobrist");
    try {
      execFileSync(
        cli,
        ["database", "create", "crates/cli/tests/fixtures/clean.pgn", database],
        { cwd: root },
      );
      mkdirSync(profile, { recursive: true });
      writeFileSync(
        join(profile, "databases.json"),
        JSON.stringify([database]),
      );
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string")
        throw Error("Expected a port");

      await visitPage(
        work,
        "Events",
        async (app) => {
          const events = app.$('main[data-section="Events"]:not([hidden])');
          const save = async () => {
            const panel = app.$("dialog[open]");
            const destination = panel.$('select[aria-label="Database"]');
            await destination.waitForDisplayed();
            // WebDriver cannot interact with the platform's native select popup.
            await app.execute(
              'const select=arguments[0]; select.value=arguments[1]; select.dispatchEvent(new Event("change",{bubbles:true}));',
              await destination.getElement(),
              database,
            );
            await panel.$("button=Save").click();
            await panel.waitForDisplayed({ reverse: true });
          };
          await app.setWindowSize(1280, 800);
          await expect(events.$("h2")).toHaveText("Spring Open");
          await expect(events.$$("article cg-board")).toBeElementsArrayOfSize(
            2,
          );
          await app.saveScreenshot(join(root, "target/e2e/events.png"));
          const first = events.$("article");
          await app.execute(
            "arguments[0].focus()",
            await first.$('[aria-label^="Open game"]').getElement(),
          );
          await first.$('[aria-label="Save game to database…"]').click();
          await save();
          await expect(events.$('[role="status"]')).toHaveText("Saved 1 game.");
          await events.$('[aria-label="Round actions"]').click();
          await app
            .$('[role="menuitem"][aria-label="Save round to database…"]')
            .click();
          await save();
          await expect(events.$('[role="status"]')).toHaveText(
            "Saved 1 game. 1 already in this database.",
          );
          const exported = execFileSync(cli, ["database", "export", database], {
            encoding: "utf8",
          });
          expect(exported.match(/\[White ".*?"\]/g)).toEqual([
            '[White "Alpha"]',
            '[White "Gamma"]',
            '[White "Ash"]',
            '[White "Elm"]',
          ]);
          expect(exported.match(/\[GameURL /g)).toHaveLength(2);
          await events.$('[aria-label="Past week"]').click();
          await expect(events.$("h2")).toHaveText("City Cup");
          await events.$('button[aria-label^="Open game · Oak"]').click();
          await expect(
            app.$(
              'main[data-game]:not([hidden]) section[aria-label="Notation"] [aria-current]',
            ),
          ).toHaveText("Qh4#");
        },
        { ZOBRIST_TEST_EXPORT_PORT: String(address.port) },
      );
    } finally {
      server.close();
      removeFolder(work);
    }
  });
});
