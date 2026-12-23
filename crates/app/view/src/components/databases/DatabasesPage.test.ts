import { beforeEach, expect, test, vi } from "vitest";
import type { PageApp } from "../../component";
import { ask } from "../../ipc";
import { convertPgn } from "./DatabasesPage";

vi.mock("../../ipc", () => ({ ask: vi.fn(), errorText: String }));

const app = {
  openDocument: vi.fn(),
  closeDocument: vi.fn(),
  renameDocument: vi.fn(),
  followSelection: vi.fn(() => () => true),
  showPage: vi.fn(),
  openOnBoard: vi.fn(),
  tell: vi.fn(),
} satisfies PageApp;

const source = "/Lines/Example-Lines.pgn";
const requests = () => vi.mocked(ask).mock.calls.map(([request]) => request);

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(ask).mockReset();
});

test("converting a PGN names its source to the picker, and a cancelled picker imports nothing", async () => {
  vi.mocked(ask).mockResolvedValueOnce({
    type: "PickNewDatabasePath",
    path: null,
  });
  convertPgn(source, app);
  // The page takes the next conversion only after the cancelled one has ended.
  await new Promise((resolve) => setTimeout(resolve));
  expect(requests()).toEqual([{ type: "PickNewDatabasePath", source }]);
  expect(app.openDocument).not.toHaveBeenCalled();

  const chosen = "/Elsewhere/Another name.zobrist";
  vi.mocked(ask)
    .mockResolvedValueOnce({ type: "PickNewDatabasePath", path: chosen })
    .mockResolvedValueOnce({
      type: "ImportDatabase",
      entries: [{ name: "Another name.zobrist", path: chosen }],
      path: chosen,
      games: 2,
      problems: 0,
      firstProblem: null,
    });
  convertPgn(source, app);
  await vi.waitFor(() => expect(app.openDocument).toHaveBeenCalledOnce());
  expect(requests().slice(1)).toEqual([
    { type: "PickNewDatabasePath", source },
    { type: "ImportDatabase", source, destination: chosen },
  ]);
  expect(app.openDocument).toHaveBeenCalledWith(
    chosen,
    "Another name",
    undefined,
  );
});
