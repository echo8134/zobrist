import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { FilesToolbar } from "./FilesToolbar";

vi.mock("../ipc", () => ({ ask: vi.fn(), errorText: String }));

test("Download databases sits beside Open library folder with a closed explanation", () => {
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
      kind="All files"
      filter={vi.fn()}
      search=""
      query={vi.fn()}
      show={vi.fn()}
      setup={vi.fn()}
    />,
  );
  const labels = Array.from(
    markup.matchAll(/<button [^>]*aria-label="([^"]+)"/g),
    ([, label]) => label,
  );
  expect(labels).toEqual([
    "Search files",
    "Open library folder",
    "Download databases",
  ]);
  expect(markup).toMatch(
    /<button type="button" aria-label="Download databases" title="Download databases" aria-haspopup="dialog"/,
  );

  const [dialog, opening, title] =
    markup.match(/<dialog([^>]*)>.*<h2 id="([^"]+)"[^>]*>.*<\/dialog>/) ?? [];
  expect(opening).toContain(`aria-labelledby="${title}"`);
  expect(opening).not.toMatch(/\sopen\b/);
  expect(dialog).toContain(">Download databases</h2>");
  expect(dialog).toContain(
    ">Database downloads are coming soon. You&#x27;ll be able to save a database to your local library.</p>",
  );
  expect(
    dialog?.match(/<form method="dialog"[^>]*><button[^>]*>Close</g),
  ).toHaveLength(1);
  expect(dialog?.match(/<button/g)).toHaveLength(1);
});
