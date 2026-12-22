import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { ReferenceGame } from "./ReferenceGame";

const game = {
  number: 537,
  white: "Ada",
  black: "Ben",
  event: "Cup",
  result: "1/2-1/2",
  ply: 82,
  year: null,
};

test("a direct match shows both players, the compact draw and an unknown year", () => {
  const view = renderToStaticMarkup(
    <ReferenceGame game={game} busy={false} open={vi.fn()} />,
  );
  expect(view).toContain('title="#537 · Ada vs Ben · Cup"');
  expect(view).toContain(">Ada</span>");
  expect(view).toContain(">Ben</span>");
  expect(view).toContain("<strong>½–½</strong>");
  expect(view).toContain(">Cup</span><span>–</span>");
  expect(view).not.toContain("disabled");
});

test("opening a game disables direct matches but leaves table selection available", () => {
  const web = renderToStaticMarkup(
    <ReferenceGame game={{ ...game, year: 2026 }} busy open={vi.fn()} />,
  );
  expect(web).toMatch(/<button[^>]*disabled/);
  expect(web).toContain("<span>2026</span>");
  const table = renderToStaticMarkup(
    <ReferenceGame
      game={{ ...game, date: "?" }}
      busy
      open={vi.fn()}
      browse={{
        className: "players",
        display: "white",
        selected: false,
        focused: { current: null },
        step: vi.fn(),
      }}
    />,
  );
  expect(table).toContain('aria-label="Select Ada – Ben"');
  expect(table).toMatch(/tabindex="-1"/i);
  expect(table).toContain(">Ada</button>");
  expect(table).not.toContain("disabled");
});

test("arrow keys select a table game and Enter opens that exact match once", () => {
  const match = { ...game, path: "Cup.zobrist", date: "?" };
  const open = vi.fn();
  const step = vi.fn();
  const button = ReferenceGame({
    game: match,
    busy: false,
    open,
    browse: {
      className: "players",
      display: "pair",
      selected: true,
      focused: { current: null },
      step,
    },
  });
  const press = (key: string, repeat = false) => {
    const event = {
      key,
      repeat,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    };
    button.props.onKeyDown(event);
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(event.stopPropagation).toHaveBeenCalledOnce();
  };
  press("ArrowDown");
  press("ArrowUp");
  expect(step.mock.calls).toEqual([[1], [-1]]);
  expect(open).not.toHaveBeenCalled();
  press("Enter");
  press("Enter", true);
  expect(open).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ path: "Cup.zobrist", number: 537, ply: 82 }),
  );
});
