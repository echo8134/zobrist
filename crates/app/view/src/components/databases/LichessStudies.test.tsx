import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { StudyList } from "./LichessStudies";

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
