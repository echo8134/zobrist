import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { ImportPage } from "./ImportPage";
import type { Listed } from "./PageArea";

vi.mock("../ipc", () => ({ ask: vi.fn(), errorText: String }));

test("the Import page shows what the components bring in, one place at a time", () => {
  const page = (name: string, imports: object) =>
    ({ component: { name, imports }, app: {} }) as unknown as Listed;
  const markup = renderToStaticMarkup(
    <ImportPage
      active
      pages={[
        page("Databases", {
          Lichess: () => <p>Studies</p>,
          "PGN file": () => <p>Choose a file</p>,
        }),
        page("My games", { Lichess: () => <p>Your games</p> }),
        page("Engines", {}),
      ]}
    />,
  );
  expect(markup).toMatch(/aria-current="true"[^>]*>.*?<span>Lichess</);
  expect(markup).toContain("<div><p>Studies</p><p>Your games</p></div>");
  expect(markup).toContain('<div hidden=""><p>Choose a file</p></div>');
});
