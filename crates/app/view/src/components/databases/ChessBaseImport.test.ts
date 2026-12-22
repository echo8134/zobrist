import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { ChessBaseImport } from "./ChessBaseImport";

test("the ChessBase import dialog blocks native drops until closed", () => {
  const markup = renderToStaticMarkup(
    createElement(ChessBaseImport, {
      choice: {
        source: "sample.cbh",
        destination: "sample.zobrist",
        sample: false,
      },
      onDismiss: vi.fn(),
      onImported: vi.fn(),
    }),
  );
  expect(markup).toMatch(/<dialog [^>]*data-block-file-drop/);
});
