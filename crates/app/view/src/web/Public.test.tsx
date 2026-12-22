import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { Login } from "./Login";
import { gameLines, PublicView, publicPage } from "./Public";

test("a signed-out player reaches the guide and the desktop app beside either way to sign in", () => {
  for (const google of [false, true]) {
    const page = renderToStaticMarkup(
      <Login google={google} error="" signIn={vi.fn()} />,
    );
    expect(page).toContain('<a href="#docs">Docs</a>');
    expect(page).toContain('<a href="#download">Download desktop</a>');
    expect(page).toContain("Personal access code");
    expect(page.includes("/auth/google")).toBe(google);
  }
});

test("recovering a draft or resuming a session offers no way to wander off", () => {
  for (const page of [
    <Login key="google" google recovery="google" error="" signIn={vi.fn()} />,
    <Login key="code" google recovery="code" error="" signIn={vi.fn()} />,
    <Login key="resume" google resume error="" signIn={vi.fn()} />,
  ]) {
    const view = renderToStaticMarkup(page);
    expect(view).not.toContain("#docs");
    expect(view).not.toContain("#download");
  }
});

test.each([
  ["#docs", "docs"],
  ["#download", "download"],
  ["", undefined],
  ["#sign-in", undefined],
  ["#constructor", undefined],
])("the address %s opens the public page %s", (hash, expected) => {
  expect(publicPage(hash)).toBe(expected);
});

test("the guide offers the example games, both lines and the way back to sign-in", () => {
  const page = renderToStaticMarkup(<PublicView page="docs" />);
  expect(page).toContain(
    'href="https://raw.githubusercontent.com/echo8134/zobrist/v0.3.0/crates/cli/tests/fixtures/clean.pgn"',
  );
  expect(page).toContain("Qxf7#</button>");
  expect(page).toContain("g6</button>");
  expect(page).toContain('href="#sign-in"');
  expect(page).not.toContain("<form");
});

test("the download names its version and platform before the published AppImage", () => {
  const page = renderToStaticMarkup(<PublicView page="download" />);
  const link = page.indexOf(
    'href="https://github.com/echo8134/zobrist/releases/download/v0.3.0/zobrist_0.3.0_amd64.AppImage"',
  );
  expect(link).toBeGreaterThan(-1);
  const before = page.slice(0, link);
  expect(before).toContain("0.3.0");
  expect(before).toContain("Linux x86-64");
  expect(page).toContain(
    'href="https://github.com/echo8134/zobrist/releases/tag/v0.3.0"',
  );
  expect(page).toContain(
    'href="https://github.com/echo8134/zobrist/blob/main/first-game.md"',
  );
  expect(page.slice(link)).toContain(
    'href="https://github.com/echo8134/zobrist/releases/download/v0.3.0/zobrist-x86_64-unknown-linux-gnu.tar.gz"',
  );
});

test("the guide plays the first example game and the move that saves Black", () => {
  const { played, saved } = gameLines;
  expect(played.map(({ san }) => san).join(" ")).toBe(
    "e4 e5 Qh5 Nc6 Bc4 Nf6?? Qxf7#",
  );
  expect(saved.map(({ san }) => san).join(" ")).toBe(
    "e4 e5 Qh5 Nc6 Bc4 g6 Qf3",
  );
  expect(played[0]?.fen).toBe(
    "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1",
  );
  expect(played[1]?.fen).toBe(
    "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq e6 0 2",
  );
  expect(played.at(-1)?.fen).toBe(
    "r1bqkb1r/pppp1Qpp/2n2n2/4p3/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 0 4",
  );
  expect(saved.at(-1)?.fen).toBe(
    "r1bqkbnr/pppp1p1p/2n3p1/4p3/2B1P3/5Q2/PPPP1PPP/RNB1K1NR b KQkq - 1 4",
  );
});

test("every guide position is the one before it with the highlighted move played", () => {
  for (const line of Object.values(gameLines)) {
    const board = pieces("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR");
    for (const { fen, lastMove } of line) {
      board.set(lastMove.to, board.get(lastMove.from) ?? "missing");
      board.delete(lastMove.from);
      expect(pieces(fen)).toEqual(board);
    }
  }
});

function pieces(fen: string) {
  const board = new Map<string, string>();
  const [placement = ""] = fen.split(" ");
  for (const [row, rank] of placement.split("/").entries()) {
    let file = 0;
    for (const symbol of rank) {
      if (/\d/.test(symbol)) file += Number(symbol);
      else {
        board.set(`${"abcdefgh".charAt(file)}${8 - row}`, symbol);
        file += 1;
      }
    }
  }
  return board;
}
