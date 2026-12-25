import type { Answers } from "./answers";
import type { Client } from "./api";
import type { Games } from "./games";
import type { OpenGames } from "./saving";
import { samplePgn } from "./tourSteps";

const key = "zobrist.welcomed";

function welcomed() {
  try {
    return window.localStorage.getItem(key) !== null;
  } catch {
    // Without storage the welcome would come back with every visit.
    return true;
  }
}

/**
 * The welcome comes once in a browser, and only to a player who has saved nothing yet. One who
 * came with a game from a link wants to see that game, so the welcome waits for the next visit.
 */
export function welcomeAnswers(api: Client, broughtGame: boolean): Answers {
  return {
    IsNewPlayer: async ({ type }) => {
      if (broughtGame || welcomed()) return { type, new: false };
      const saved = await api.analyses().catch(() => undefined);
      return {
        type,
        new: saved?.items.length === 0 && !saved.damaged?.length,
      };
    },
    EndWelcome: ({ type }) => {
      window.localStorage.setItem(key, "true");
      return { type };
    },
  };
}

/** The games of a page, and those that it keeps for a reload: all but the sample of the tour. */
export function withoutSample(opened: Games): {
  games: Games;
  kept: OpenGames;
} {
  const samples = new Set<number>();
  const games: Games = {
    ...opened,
    answers: {
      ...opened.answers,
      OpenPgnText: (request) => {
        const answer = opened.answers.OpenPgnText(request);
        if (request.text === samplePgn && answer.opened)
          samples.add(answer.opened.game);
        return answer;
      },
    },
  };
  const numbers = () => opened.numbers().filter((game) => !samples.has(game));
  return { games, kept: { ...games, numbers } };
}
