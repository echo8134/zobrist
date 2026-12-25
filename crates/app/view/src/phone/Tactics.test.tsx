import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, test, vi } from "vitest";
import type { GamePicture } from "../generated/GamePicture";
import { ask } from "../ipc";
import { TacticsPage, tacticsApp } from "./Tactics";

vi.mock("../ipc", async (original) => ({
  ...(await original<typeof import("../ipc")>()),
  ask: vi.fn(() => new Promise(() => {})),
}));
vi.mock("../components/list", () => ({
  components: [{ name: "Tactics", page: { view: () => "A puzzle" } }],
}));
beforeEach(() => {
  vi.mocked(ask).mockClear();
});

const picture = {} as GamePicture;

test("a puzzle goes to the one board of the phone", () => {
  const openGame = vi.fn();
  const app = tacticsApp(() => true, vi.fn(), openGame);
  app.openOnBoard({ game: 7, picture });
  expect(openGame).toHaveBeenCalledWith({ game: 7, picture });
  expect(ask).not.toHaveBeenCalled();
});

test("a puzzle that comes after the player has left the page closes without a word", () => {
  const openGame = vi.fn();
  const app = tacticsApp(() => false, vi.fn(), openGame);
  app.openOnBoard({ game: 7, picture, background: true });
  expect(openGame).not.toHaveBeenCalled();
  expect(ask).toHaveBeenCalledWith({ type: "CloseGame", game: 7 });
});

test("the page stays behind the board, out of sight", () => {
  const page = (active: boolean) =>
    renderToStaticMarkup(
      <TacticsPage
        active={active}
        show={vi.fn()}
        back={vi.fn()}
        openGame={vi.fn()}
      />,
    );
  expect(page(true)).toMatch(/^<div><section.*A puzzle/);
  expect(page(false)).toMatch(/^<div hidden=""><section.*A puzzle/);
});
