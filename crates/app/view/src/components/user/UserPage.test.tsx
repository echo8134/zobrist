import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, test, vi } from "vitest";
import type { LichessRow } from "../../generated/LichessRow";
import type { ZobristRow } from "../../generated/ZobristRow";
import { UserPage } from "./UserPage";

// Static rendering runs no effects, so the three accounts arrive as initial state,
// in the order in which the page reads them.
const shown = vi.hoisted(() => ({ rows: [] as unknown[] }));
vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  return {
    ...react,
    useState: (initial: unknown) =>
      react.useState(initial === undefined ? shown.rows.shift() : initial),
  };
});

const transfer = vi.hoisted(() => ({ pending: false }));
vi.mock("../../ipc", async (original) => ({
  ...(await original<typeof import("../../ipc")>()),
  subscribeLichessTransfer: () => () => {},
  lichessTransferPending: () => transfer.pending,
}));
beforeEach(() => {
  transfer.pending = false;
});

type ChessComRow = { state: "Empty" } | { state: "Saved"; name: string };

function page({
  lichess = { state: "NotConnected" },
  zobrist = { state: "Disabled" },
  chessCom = { state: "Empty" },
}: {
  lichess?: LichessRow;
  zobrist?: ZobristRow;
  chessCom?: ChessComRow;
}) {
  shown.rows = [lichess, zobrist, chessCom];
  return renderToStaticMarkup(<UserPage active onAccountChange={vi.fn()} />);
}
const button = (markup: string, label: string) =>
  markup.match(new RegExp(`<button[^>]*>${label}</button>`))?.[0];

test("without a Google client every sign-in method is visible and disabled", () => {
  const markup = page({});
  for (const method of ["Google", "Apple", "email"])
    expect(button(markup, `Continue with ${method}`)).toContain('disabled=""');
  expect(markup).toContain(
    "Google is unavailable because sign-in is not set up in this copy of Zobrist.",
  );
  expect(markup).toContain("Apple and email are unavailable.");
});

test("a configured Google client offers one way to sign in or register, without promising access", () => {
  const markup = page({ zobrist: { state: "SignedOut", message: null } });
  expect(button(markup, "Continue with Google")).not.toContain("disabled");
  expect(button(markup, "Continue with Apple")).toContain('disabled=""');
  expect(button(markup, "Continue with email")).toContain('disabled=""');
  expect(markup).toContain(
    "Continue with Google to sign in or create an account.",
  );
  expect(markup).toContain("Closed beta access is granted separately.");
});

test("a failed sign-in shows its reason and can be started again", () => {
  const markup = page({
    zobrist: { state: "SignedOut", message: "Sign-in timed out. Try again." },
  });
  expect(markup).toMatch(
    /<p role="alert"[^>]*>Sign-in timed out\. Try again\.<\/p>/,
  );
  expect(button(markup, "Continue with Google")).not.toContain("disabled");
});

test("a waiting sign-in can be cancelled and a session can be ended", () => {
  const waiting = page({ zobrist: { state: "Waiting" } });
  expect(waiting).toContain("Waiting for Google in your browser");
  expect(button(waiting, "Cancel")).toBeDefined();
  expect(waiting).not.toContain("Continue with");
  const signedIn = page({
    zobrist: { state: "SignedIn", name: "Alice", checkAfter: 60 },
  });
  expect(signedIn).toContain("Signed in as <bdi>Alice</bdi>");
  expect(button(signedIn, "Sign out")).toBeDefined();
  expect(signedIn).not.toContain("Continue with");
});

test("a connected Lichess account can be disconnected and leaves its games to My games", () => {
  const markup = page({ lichess: { state: "Connected", name: "RookExample" } });
  expect(markup).toContain("Connected as RookExample");
  expect(button(markup, "Disconnect")).not.toContain("disabled");
  expect(markup).not.toContain('type="date"');
  expect(markup).not.toContain("Download games");
});

test("Lichess cannot be disconnected while a download or import is running", () => {
  const lichess: LichessRow = { state: "Connected", name: "RookExample" };
  transfer.pending = true;
  const running = page({ lichess });
  expect(running).toContain("Connected as RookExample");
  expect(button(running, "Disconnect")).toContain('disabled=""');
  transfer.pending = false;
  expect(button(page({ lichess }), "Disconnect")).not.toContain("disabled");
});

test("a Chess.com username is a public source that verifies nobody", () => {
  const empty = page({});
  expect(empty).toContain(
    "Saving does not verify the username or fetch games.",
  );
  expect(empty).toContain("<form class=");
  expect(empty).toContain("No username saved");
  expect(button(empty, "Save username")).toContain('disabled=""');
  expect(empty).toContain("Zobrist is not affiliated with Chess.com.");
  const saved = page({ chessCom: { state: "Saved", name: "rookexample" } });
  expect(saved).toContain(
    "Public username <bdi>rookexample</bdi>, not verified",
  );
  expect(button(saved, "Remove")).toContain(
    'aria-label="Remove Chess.com username"',
  );
  expect(saved).toContain("keeps the games you already imported");
  expect(saved).not.toContain("<form");
  expect(saved).toContain("Zobrist is not affiliated with Chess.com.");
});
