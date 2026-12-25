import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { FilesToolbar } from "./FilesToolbar";

function buttons(importing: boolean) {
  const listing = {
    open: vi.fn(),
    create: vi.fn(),
    busy: false,
    ready: true,
    count: 0,
    content: null,
  };
  const markup = renderToStaticMarkup(
    <FilesToolbar
      databases={listing}
      pgn={listing}
      show={vi.fn()}
      setup={vi.fn()}
      importing={importing}
      setImporting={vi.fn()}
    />,
  );
  return [...markup.matchAll(/<button ([^>]*)>(.*?)<\/button>/g)].map(
    ([, attributes, content]) => ({
      name: content?.match(/(?:^|>)([^<>]+)/)?.[1],
      pressed: attributes?.match(/aria-pressed="(\w+)"/)?.[1],
    }),
  );
}

test("Files offers Open, New and Import, and Import stays marked on its page", () => {
  expect(buttons(false)).toEqual([
    { name: "Open", pressed: undefined },
    { name: "New", pressed: undefined },
    { name: "Import", pressed: "false" },
  ]);
  expect(buttons(true)[2]).toEqual({ name: "Import", pressed: "true" });
});
