import { expect, test, vi } from "vitest";
import { topGame } from "./LiveGame";

const ask = vi.hoisted(() => vi.fn());
vi.mock("../../ipc", () => ({ ask, errorText: String }));

const event = (id: string, live = true) => ({
  id,
  name: id,
  round: { id: `round ${id}`, name: "Round 1", live },
});
const game = (white: string, whiteElo: string, result = "*") => ({
  white,
  whiteElo,
  blackElo: "2500",
  result,
});

test("the top game comes from any live round and later only its own round is read", async () => {
  const rounds: Record<string, object[]> = {
    "round club": [game("Ash", "1900")],
    "round open": [game("Elm", "2650", "1-0"), game("Oak", "2600")],
  };
  ask.mockImplementation(async ({ type, roundId }) => {
    if (type === "ListBroadcasts")
      return {
        events: [
          event("club"),
          event("broken"),
          event("open"),
          event("past", false),
        ],
        error: null,
      };
    const games = rounds[roundId];
    return { snapshot: "1", games: games ?? [], error: games ? null : "No" };
  });
  const read = () =>
    ask.mock.calls.flatMap(([{ roundId }]) => (roundId ? [roundId] : []));
  expect(await topGame(() => true)).toMatchObject({
    event: { name: "open" },
    index: 1,
    game: { white: "Oak" },
  });
  expect(read()).toEqual(["round club", "round broken", "round open"]);
  ask.mockClear();
  await topGame(() => true);
  expect(read()).toEqual(["round open"]);
  // Once its last game ends, the other rounds take over.
  rounds["round open"] = [game("Oak", "2600", "0-1")];
  expect(await topGame(() => true)).toMatchObject({ game: { white: "Ash" } });
});
