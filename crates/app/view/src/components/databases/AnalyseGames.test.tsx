import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import type { GameAnalysis } from "../../generated/GameAnalysis";
import { AnalysisReport, timeLeft } from "./AnalyseGames";

const running: GameAnalysis = {
  source: "/games/Club.zobrist",
  destination: "/games/Analysed.zobrist",
  games: 3,
  positions: 200,
  done: 90,
  seconds_left: 110,
  finished: [
    {
      number: 4,
      white: "Ada",
      black: "Ben",
      white_loss: 18,
      black_loss: null,
    },
  ],
  end: null,
};
const text = (analysis: GameAnalysis) =>
  renderToStaticMarkup(<AnalysisReport analysis={analysis} />)
    .replace(/<[^>]+>/g, "|")
    .replace(/\|+/g, "|");

test("a running analysis shows its game, the time left and the finished games", () => {
  const shown = text(running);
  expect(shown).toContain("|Game 2 of 3 · about 2 min left|");
  expect(shown).toContain("|Ada|18|Ben|–|");
  expect(shown).not.toContain("Saved in");
  expect(text({ ...running, positions: 0, finished: [] })).toBe(
    "|Starting the engine…|",
  );
});

test("the end says what became of the games", () => {
  const end = (end: GameAnalysis["end"], finished = running.finished) =>
    text({ ...running, finished, end });
  expect(end({ type: "Saved", failure: null })).toContain(
    "|Saved in /games/Analysed.zobrist|",
  );
  expect(end({ type: "Saved", failure: "The engine disconnected." })).toContain(
    "|The engine did not reach the other games. The engine disconnected.|",
  );
  expect(end({ type: "Stopped" }, [])).toBe(
    "|No game was finished, so there is no new database.|",
  );
  expect(end({ type: "Failed", message: "Not enough space." }, [])).toBe(
    "|Not enough space.|",
  );
});

test("the time left is rounded to minutes", () => {
  expect([0, 29, 30, 89, 3569, 3600, 9000].map(timeLeft)).toEqual([
    "less than a minute left",
    "less than a minute left",
    "about 1 min left",
    "about 1 min left",
    "about 59 min left",
    "about 1 h 0 min left",
    "about 2 h 30 min left",
  ]);
});
