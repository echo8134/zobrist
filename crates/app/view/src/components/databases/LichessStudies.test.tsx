import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import type { LichessStudy } from "../../generated/LichessStudy";
import {
  type StudyImport,
  StudyList,
  useLichessStudies,
} from "./LichessStudies";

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

function Files({ latest = null }: { latest?: StudyImport | null }) {
  return useLichessStudies({
    active: true,
    busy: false,
    latest,
    onImport: vi.fn(),
    onChoosePlace: vi.fn(),
    onOpen: vi.fn(),
  });
}

function openGroup(studies: LichessStudy[], title = "") {
  shown.answers = [{ name: "RookExample" }, { kind: "Ready", studies }];
  shown.title = title;
  const markup = renderToStaticMarkup(<Files />);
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
      onChoosePlace={vi.fn()}
    />,
  );
  expect(markup).toContain('aria-label="Import Rook endings (Study001)"');
  expect(markup).toContain("<small>Study001</small>");
  expect(markup).toContain('aria-label="Import Rook endings (Study003)"');
  expect(markup).toContain("<small>Study003</small>");
  expect(markup).toContain('aria-label="Import White"');
  expect(markup).not.toContain("Study002");
});

test("opening the group lists every study in Lichess order and counts them", () => {
  const { imports, count, markup } = openGroup(training(163));
  expect(imports).toHaveLength(163);
  expect(imports.slice(0, 2)).toEqual(["Training 1", "Training 2"]);
  expect(imports.at(-1)).toBe("Training 163");
  expect(count).toBe("163");
  expect(markup).toContain('aria-label="Search Lichess studies"');
});

test("each study can be imported at once or to a chosen place", () => {
  const { markup } = openGroup(training(1));
  expect(markup).toContain('aria-label="Import Training 1"');
  expect(markup).toContain('aria-label="Choose a place for Training 1"');
});

test("an import without a question tells where the study went or why it failed", () => {
  function report(latest: StudyImport) {
    shown.answers = [{ name: "RookExample" }, { kind: "Ready", studies: [] }];
    shown.title = "";
    const markup = renderToStaticMarkup(<Files latest={latest} />);
    return Array.from(markup.matchAll(/>([^<]+)/g), ([, text]) => text).join(
      "",
    );
  }
  const name = "Endgames";
  const path = "/Zobrist/Databases/Endgames.zobrist";
  expect(report({ kind: "Importing", name })).toContain(
    "Importing “Endgames”…",
  );
  expect(report({ kind: "Saved", name, path, games: 1 })).toContain(
    `Imported 1 game from “Endgames”. Saved as${path}`,
  );
  expect(
    report({ kind: "Failed", name, message: "Too many requests." }),
  ).toContain("“Endgames” was not imported. Too many requests.");
});

test("the group search finds the last of 200 studies in any capitalization", () => {
  const studies = training(200, { 200: "Zwischenzug puzzles" });
  const { imports, count, markup } = openGroup(studies, " zWISCHENZUG ");
  expect(imports).toEqual(["Zwischenzug puzzles"]);
  expect(count).toBe("1");
  expect(markup).toContain('value=" zWISCHENZUG "');
});

test("the group search finds a study without its accents", () => {
  const studies = training(3, { 2: "Grünfeld für Søren" });
  expect(openGroup(studies, "grunfeld fur soren").imports).toEqual([
    "Grünfeld für Søren",
  ]);
});

test("a title shared by rows 10 and 11 carries an ID before and after the search", () => {
  const studies = training(200, { 10: "Rook endings", 11: "Rook endings" });
  const before = openGroup(studies);
  expect(before.imports.slice(9, 11)).toEqual([
    "Rook endings (Study010)",
    "Rook endings (Study011)",
  ]);
  expect(before.markup).toContain("<small>Study010</small>");
  const found = openGroup(studies, "ROOK");
  expect(found.imports).toEqual([
    "Rook endings (Study010)",
    "Rook endings (Study011)",
  ]);
  const missing = openGroup(studies, "Najdorf");
  expect(missing.imports).toEqual([]);
  expect(missing.count).toBe("0");
  expect(missing.markup).toContain("No matching studies.");
});

test("clearing the group search brings every study back", () => {
  const studies = training(200);
  const found = openGroup(studies, " Training 1 ");
  expect(found.imports).toHaveLength(111);
  expect(found.count).toBe("111");
  const cleared = openGroup(studies, "  ");
  expect(cleared.imports).toHaveLength(200);
  expect(cleared.count).toBe("200");
});
