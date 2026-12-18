import type { EffectCallback } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { components } from "../components/list";
import type { FileCollection } from "../generated/FileCollection";
import { PageArea } from "./PageArea";

const ask = vi.hoisted(() =>
  vi.fn(async (_: { type: string }): Promise<unknown> => ({})),
);
vi.mock("../ipc", () => ({ ask, errorText: String }));
const effects = vi.hoisted(() => [] as EffectCallback[]);
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useSyncExternalStore: (_: unknown, current: () => unknown) => current(),
  useEffect: (run: EffectCallback) => effects.push(run),
}));

test("Files waits for the first PGN list even when the database list is empty", async () => {
  const app = {
    openDocument: vi.fn(),
    closeDocument: vi.fn(),
    renameDocument: vi.fn(),
    followSelection: vi.fn(),
    showPage: vi.fn(),
    openOnBoard: vi.fn(),
    tell: vi.fn(),
  };
  const pages = components.flatMap((component) =>
    component.name === "Files" || component.name === "Databases"
      ? [{ component, app }]
      : [],
  );
  const render = () =>
    renderToStaticMarkup(
      <PageArea page="Home" tabs={[]} change={vi.fn()} pages={pages} />,
    );
  let finish = (_: FileCollection) => {};
  const pending = new Promise<FileCollection>((resolve) => {
    finish = resolve;
  });
  ask.mockImplementation(async ({ type }) => {
    if (type === "ListDatabases") return { entries: [] };
    if (type === "LibraryCards") return { cards: {} };
    if (type === "GetFileCollection") return { collection: await pending };
    throw new Error(type);
  });
  render();
  for (const effect of effects) effect();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(ask).toHaveBeenCalledWith({ type: "LibraryCards" });
  expect(ask).toHaveBeenCalledWith({ type: "GetFileCollection" });
  expect(render()).not.toContain("Open a file to get started");
  finish({
    type: "Ready",
    entries: [{ kind: "File", name: "League.pgn", path: "/League.pgn" }],
  });
  await vi.waitFor(() => expect(render()).toContain("League.pgn"));
  expect(render()).toContain('aria-label="Open library folder"');
});
