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
  it("opens a tournament like a database, saves its games once and opens a past game at its last move", async () => {
    const live = {
      tour: { id: "LIVE0001", name: "Spring Open" },
      round: { id: "ROUND001", name: "Round 1", ongoing: true },
    };
    const past = {
      tour: { id: "PAST0001", name: "City Cup" },
      round: { id: "ROUND002", name: "Final", finishedAt: Date.now() - 60000 },
    };
    const earlier = {
      ...past,
      round: { id: "ROUND003", name: "Semifinal", finishedAt: 1000 },
    };
    function game(
      event: typeof live | typeof past | typeof earlier,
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
      [
        "/api/broadcast/LIVE0001",
        JSON.stringify({ tour: live.tour, rounds: [live.round] }),
      ],
      [
        "/api/broadcast/PAST0001",
        JSON.stringify({
          tour: past.tour,
          rounds: [earlier.round, past.round],
        }),
      ],
      [
        "/api/broadcast/round/ROUND001.pgn",
        game(live, "BOARD001", "Ash", "1. e4 c5 *") +
          game(live, "BOARD002", "Elm", "1. d4 d5 *"),
      ],
      [
        "/api/broadcast/round/ROUND002.pgn",
        game(past, "BOARD003", "Oak", "1. f3 e5 2. g4 Qh4# 0-1"),
      ],
      [
        "/api/broadcast/round/ROUND003.pgn",
        game(earlier, "BOARD004", "Yew", "1. c4 c5 0-1"),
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
          const tournament = app.$('main[data-document="LIVE0001"]');
          const rows = () => tournament.$$("tbody tr");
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
          const top = events.$('section[aria-label="Top game right now"]');
          await expect(top.$("strong")).toHaveText("Ash - Birch");
          await expect(
            events.$('section[aria-label="More top games"] strong'),
          ).toHaveText("Elm - Birch");
          await events
            .$('section[aria-label="Live tournaments"]')
            .$('button[title="Spring Open"]')
            .click();
          await expect(tournament.$("h2")).toHaveText("Spring Open");
          await expect(rows()).toBeElementsArrayOfSize(2);
          await expect(rows()[1]).toHaveText(expect.stringContaining("Live"));
          await app.saveScreenshot(join(root, "target/e2e/events.png"));
          await tournament.$("button=Save to database…").click();
          await save();
          const status = tournament.$('[role="toolbar"] [role="status"]');
          await expect(status).toHaveText("Saved 1 game.");
          await tournament.$("button=Save round…").click();
          await save();
          await expect(status).toHaveText(
            "Saved 1 game. 1 already in this database.",
          );
          await tournament.$("button=Boards").click();
          await expect(tournament.$$("article")).toBeElementsArrayOfSize(2);
          await tournament.$("button=List").click();
          await tournament
            .$('input[aria-label="Player or opening"]')
            .setValue("elm");
          await expect(rows()).toBeElementsArrayOfSize(1);
          await expect(
            tournament.$('aside[aria-label="Game preview"] h2'),
          ).toHaveText("Elm – Birch");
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
          await app.$("nav").$("aria/Events").click();
          await events
            .$('section[aria-label="Past week"]')
            .$('button[title="City Cup"]')
            .click();
          const finished = app.$('main[data-document="PAST0001"]');
          await expect(finished.$("h2")).toHaveText("City Cup");
          const shown = finished.$('aside[aria-label="Game preview"] h2');
          await expect(shown).toHaveText("Oak – Birch");
          for (const [round, players] of [
            ["Semifinal", "Yew – Birch"],
            ["Final", "Oak – Birch"],
          ] as const) {
            await finished.$('button[aria-label^="Round: "]').click();
            await finished
              .$(`[role="menu"][aria-label="Round"] [aria-label="${round}"]`)
              .click();
            await expect(shown).toHaveText(players);
          }
          await finished.$("button=Open game").click();
          await expect(
            app.$(
              'main[data-game]:not([hidden]) section[aria-label="Notation"] [aria-current]',
            ),
          ).toHaveText("Qh4#");

          // The games stay on the screen while the board beside them has the focus.
          await app.$("header").$("button=Spring Open").click();
          await app.$("header").$("aria/Open in split view").click();
          await app
            .$('main[aria-label="Choose a view"]')
            .$("button=New board")
            .click();
          await expect(
            app.$('main[data-pane="right"][data-game]'),
          ).toHaveAttribute("data-focused", "true");
          await expect(tournament).toHaveAttribute("data-pane", "left");
          await expect(
            tournament.$('aside[aria-label="Game preview"] cg-board'),
          ).toBeDisplayed();
          await tournament.$("button=Boards").click();
          await expect(tournament).toHaveAttribute("data-focused", "true");
          await app.$('main[data-pane="right"] cg-board').click();
          await expect(tournament).not.toHaveAttribute("data-focused");
          await expect(tournament.$("article cg-board")).toBeDisplayed();
          await app.saveScreenshot(join(root, "target/e2e/events-split.png"));
        },
        { ZOBRIST_TEST_EXPORT_PORT: String(address.port) },
      );
    } finally {
      server.close();
      removeFolder(work);
    }
  });
});
