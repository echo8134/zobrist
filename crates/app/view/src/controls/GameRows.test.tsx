import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { GameRows, selectGames } from "./GameRows";

const rows = [4, 17, 8, 1].map((number) => ({
  number,
  white: "Ada",
  black: "Ben",
  result: "*",
  event: "Cup",
  date: "?",
}));

test("extends the selection in display order, also when the range shrinks or reverses", () => {
  const first = selectGames(rows, undefined, 17, {});
  const down = selectGames(rows, first, 1, { shiftKey: true });
  expect([...down.numbers]).toEqual([17, 8, 1]);
  expect(down.current).toBe(1);
  const up = selectGames(rows, down, 4, { shiftKey: true });
  expect([...up.numbers]).toEqual([4, 17]);
  expect(up.current).toBe(4);
  expect(up.anchor).toBe(17);
});

test("Ctrl and Cmd toggle rows without losing independent selections", () => {
  const first = selectGames(rows, undefined, 4, { ctrlKey: true });
  const second = selectGames(rows, first, 8, { metaKey: true });
  expect([...second.numbers]).toEqual([4, 8]);
  const range = selectGames(rows, second, 1, { ctrlKey: true, shiftKey: true });
  expect([...range.numbers]).toEqual([4, 8, 1]);
  const removed = selectGames(rows, second, 8, { ctrlKey: true });
  expect(removed.current).toBe(4);
  expect([...removed.numbers]).toEqual([4]);
  const none = selectGames(rows, removed, 4, { metaKey: true });
  expect(none.numbers.size).toBe(0);
  expect(none.current).toBeUndefined();
  expect([...second.numbers]).toEqual([4, 8]);
});

test("a split PGN list selects a row before opening it", () => {
  const html = renderToStaticMarkup(
    <GameRows rows={rows} open={vi.fn()} selectBeforeOpen />,
  );
  expect(html.match(/aria-selected="false"/g)).toHaveLength(4);
  expect(html.match(/tabindex="0"/gi)).toHaveLength(1);
  expect(html).toContain('data-game-line="open"');
});

test("only a browsing list offers row previews with a single keyboard stop", () => {
  const open = vi.fn();
  const other = renderToStaticMarkup(<GameRows rows={rows} open={open} />);
  expect(other).toContain('aria-label="Open game 17"');
  expect(other).not.toContain("aria-selected");
  const table = renderToStaticMarkup(
    <GameRows
      rows={rows}
      open={open}
      browse={{
        selection: selectGames(rows, undefined, 17, {}),
        select: vi.fn(),
        copy: vi.fn(),
      }}
    />,
  );
  expect(table).toContain('aria-label="Preview game 17"');
  expect(table.match(/aria-selected="true"/g)).toHaveLength(1);
  expect(table.match(/tabindex="0"/gi)).toHaveLength(1);
  expect(open).not.toHaveBeenCalled();
});
