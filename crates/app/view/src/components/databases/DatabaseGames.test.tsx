import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { DatabaseGames, firstPage } from "./DatabaseGames";

const path = "Club.zobrist";
const answer = {
  path,
  refresh: 0,
  query: { ...firstPage, sort: "White", descending: true },
  page: {
    type: "ListDatabaseGames",
    total: 2,
    rows: [
      { number: 7, white: "Cora", black: "David" },
      { number: 3, white: "Ada", black: "Ben" },
    ].map((row) => ({ ...row, result: "*", date: "?", event: "Cup" })),
  },
};

vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  return {
    ...react,
    useState(initial: unknown) {
      if (initial === firstPage)
        return [{ ...firstPage, sort: "Black" }, vi.fn()];
      if (initial === null) return [answer, vi.fn()];
      return react.useState(initial);
    },
  };
});

test("the sort marker stays with the visible rows while another order loads", () => {
  const table = renderToStaticMarkup(
    <DatabaseGames
      path={path}
      card={{ title: "Club", role: "General", favorite: false, searches: [] }}
      busy={false}
      saveCard={vi.fn()}
      open={vi.fn()}
    />,
  );
  expect(table).toContain('aria-busy="true"');
  expect(table).toMatch(/Preview game 7.*Preview game 3/);
  expect(table).toMatch(
    /aria-sort="descending"><button[^>]*aria-label="White">White<span aria-hidden="true">▾<\/span>/,
  );
  expect(table).toContain('aria-label="Black">Black</button>');
});
