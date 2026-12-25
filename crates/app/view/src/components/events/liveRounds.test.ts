import { expect, test, vi } from "vitest";
import type { BroadcastGame } from "../../generated/BroadcastGame";
import { ask } from "../../ipc";
import { forgetBroadcasts, topGames } from "./liveRounds";

vi.mock("../../ipc", async (original) => ({
  ...(await original<typeof import("../../ipc")>()),
  ask: vi.fn(),
}));

const event = (id: string, live = true) => ({
  id,
  name: id,
  location: "",
  timeControl: "",
  round: { id: `${id}-round`, name: "Round 1", live, startsAt: null },
});
const game = (white: string, rating: string): BroadcastGame => ({
  white,
  black: "Opponent",
  whiteElo: rating,
  blackElo: rating,
  whiteClock: "",
  blackClock: "",
  turn: "white",
  fen: "initial",
  result: "*",
  lastMove: null,
  opening: "",
  eco: "",
  repertoire: null,
  engine: false,
});

test("top games come from every live round, and only the shown rounds are read again", async () => {
  const rounds = new Map([
    ["open-round", [game("Club", "1900"), game("Second", "2600")]],
    ["masters-round", [game("First", "2700")]],
    ["juniors-round", [game("Junior", "2100")]],
    ["past-round", [game("Finished", "2800")]],
  ]);
  const read: string[] = [];
  vi.mocked(ask).mockImplementation(async (request) => {
    if (request.type === "ListBroadcasts")
      return {
        type: request.type,
        events: [
          event("open"),
          event("masters"),
          event("juniors"),
          event("past", false),
        ],
        error: null,
      };
    if (request.type !== "LoadBroadcastRound") throw Error(request.type);
    read.push(request.roundId);
    const games = rounds.get(request.roundId);
    if (!games) throw Error("Lichess is busy");
    return {
      type: request.type,
      snapshot: request.roundId,
      games,
      error: null,
    };
  });
  const names = async () =>
    (await topGames(2, () => true))?.map(({ game }) => game.white);

  expect(await names()).toEqual(["First", "Second"]);
  expect(read).toEqual(["open-round", "masters-round", "juniors-round"]);

  read.length = 0;
  expect(await names()).toEqual(["First", "Second"]);
  expect(read).toEqual(["masters-round", "open-round"]);

  // A round that cannot be read gives its place to the next one.
  read.length = 0;
  rounds.delete("masters-round");
  expect(await names()).toEqual(["Second", "Junior"]);

  forgetBroadcasts();
  read.length = 0;
  rounds.set("juniors-round", [game("Junior", "2750")]);
  expect(await names()).toEqual(["Junior", "Second"]);
  expect(read).toEqual(["open-round", "masters-round", "juniors-round"]);
});
