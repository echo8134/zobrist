import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import type { LichessStudy } from "../../generated/LichessStudy";
import { StudyList, useLichessStudies } from "./LichessStudies";

// Static rendering runs no effects or events, so the account, the loaded list,
// the typed title and the opened group arrive as initial state.
const shown = vi.hoisted(() => ({ answers: [] as unknown[], title: "" }));
vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  return {
    ...react,
    useState: (initial: unknown) =>
      react.useState(
        initial === undefined
          ? shown.answers.shift()
          : initial === ""
            ? shown.title
            : initial === true
              ? false
              : initial,
      ),
  };
});

function training(count: number, names: Record<number, string> = {}) {
  return Array.from({ length: count }, (_, index): LichessStudy => {
    const row = index + 1;
    return {
      name: names[row] ?? `Training ${row}`,
      id: `Study${String(row).padStart(3, "0")}`,
    };
  });
}

function Files({ search }: { search: string }) {
  return useLichessStudies({
    active: true,
    search,
    busy: false,
    onImport: vi.fn(),
  });
}

function openGroup(studies: LichessStudy[], search = "", title = "") {
  shown.answers = [{ name: "RookExample" }, { kind: "Ready", studies }];
  shown.title = title;
  const markup = renderToStaticMarkup(<Files search={search} />);
  return {
    markup,
    imports: [...markup.matchAll(/aria-label="Import ([^"]*)"/g)].map(
      ([, label]) => label,
    ),
    count: markup.match(/<span>(\d+)<\/span><\/button><\/h2>/)?.[1],
  };
}

test("only studies with the same title need an ID to distinguish their import buttons", () => {
  const markup = renderToStaticMarkup(
    <StudyList
      studies={[
        { name: "Rook endings", id: "Study001" },
        { name: "White", id: "Study002" },
        { name: "Rook endings", id: "Study003" },
      ]}
      busy={false}
      onImport={vi.fn()}
    />,
  );
  expect(markup).toContain('aria-label="Import Rook endings (Study001)"');
  expect(markup).toContain("<small>Study001</small>");
  expect(markup).toContain('aria-label="Import Rook endings (Study003)"');
  expect(markup).toContain("<small>Study003</small>");
  expect(markup).toContain('aria-label="Import White"');
  expect(markup).not.toContain("Study002");
});

test("opening the group shows the first ten studies in Lichess order and counts them all", () => {
  const nine = openGroup(training(9));
  expect(nine.imports).toEqual(
    [1, 2, 3, 4, 5, 6, 7, 8, 9].map((row) => `Training ${row}`),
  );
  expect(nine.count).toBe("9");
  expect(nine.markup).not.toContain("Showing");
  const ten = openGroup(training(10));
  expect(ten.imports).toEqual(
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((row) => `Training ${row}`),
  );
  expect(ten.count).toBe("10");
  expect(ten.markup).not.toContain("Showing");
  const all = openGroup(training(200));
  expect(all.imports).toEqual(
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((row) => `Training ${row}`),
  );
  expect(all.count).toBe("200");
  expect(all.markup).toContain(
    "Showing 10 of 200 studies. Search titles to find the others.",
  );
  expect(all.markup).toContain('aria-label="Search Lichess studies"');
});

test("the group search finds the last of 200 studies in any capitalization", () => {
  const studies = training(200, { 200: "Zwischenzug puzzles" });
  const { imports, count, markup } = openGroup(studies, "", " zWISCHENZUG ");
  expect(imports).toEqual(["Zwischenzug puzzles"]);
  expect(count).toBe("1");
  expect(markup).toContain('value=" zWISCHENZUG "');
  expect(markup).not.toContain("Showing");
});

test("both searches find a study without its accents", () => {
  const studies = training(3, { 2: "Grünfeld für Søren" });
  expect(openGroup(studies, "grunfeld", "soren").imports).toEqual([
    "Grünfeld für Søren",
  ]);
});

test("a title shared by rows 10 and 11 carries an ID before and after the search", () => {
  const studies = training(200, { 10: "Rook endings", 11: "Rook endings" });
  const before = openGroup(studies);
  expect(before.imports.at(-1)).toBe("Rook endings (Study010)");
  expect(before.markup).toContain("<small>Study010</small>");
  expect(before.markup).not.toContain("Study011");
  const found = openGroup(studies, "", "ROOK");
  expect(found.imports).toEqual([
    "Rook endings (Study010)",
    "Rook endings (Study011)",
  ]);
  const missing = openGroup(studies, "", "Najdorf");
  expect(missing.imports).toEqual([]);
  expect(missing.count).toBe("0");
  expect(missing.markup).toContain("No matching studies.");
});

test("the Files search and the group search narrow together without a row limit", () => {
  const studies = training(200);
  const files = openGroup(studies, " Training 1 ");
  expect(files.imports).toHaveLength(111);
  expect(files.count).toBe("111");
  const both = openGroup(studies, "training 1", "9");
  expect(both.imports).toEqual([
    "Training 19",
    ...[109, 119, 129, 139, 149, 159, 169, 179, 189].map(
      (row) => `Training ${row}`,
    ),
    ...[190, 191, 192, 193, 194, 195, 196, 197, 198, 199].map(
      (row) => `Training ${row}`,
    ),
  ]);
  expect(both.count).toBe("20");
  const cleared = openGroup(studies, "  ", "  ");
  expect(cleared.imports).toHaveLength(10);
  expect(cleared.count).toBe("200");
});
