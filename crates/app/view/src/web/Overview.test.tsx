import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { clock } from "./Accounts";
import type {
  Account,
  Case,
  CasePage,
  ErrorCount,
  Register,
  ServerStatus,
} from "./api";
import { OverviewCards } from "./Overview";

const first = 1_766_584_800;
const second = 1_766_671_200;
const ada: Account = {
  id: "ada",
  name: "Ada",
  tier: "free",
  administrator: true,
  state: "active",
  usedBytes: 512 * 1024 ** 2,
  storageBytes: 1024 ** 3,
};
const waiting = (id: string, time?: number): Account => ({
  id,
  name: id,
  tier: "free",
  administrator: false,
  state: "waiting",
  usedBytes: 0,
  ...(time && { signedUp: { time, method: "email" } }),
});
const register: Register = {
  totalBytes: 10 * 1024 ** 3,
  assignedBytes: 1024 ** 3,
  freeBytes: 1024 ** 3,
  plusBytes: 1024 ** 3,
  accounts: [ada],
  invited: [],
};
const opened = (state: Case["state"], ...times: number[]): Case => ({
  number: 1,
  state,
  notes: "",
  messages: times.map((time) => ({
    id: `${time}-0123abcd`,
    account: { id: "ada", name: "Ada" },
    time,
    app: "web",
    text: "Hello",
  })),
});

function cards(
  accounts: Account[],
  feedback: CasePage | undefined,
  status?: ServerStatus,
  failures?: ErrorCount[],
) {
  const html = renderToStaticMarkup(
    <OverviewCards
      register={{ ...register, accounts }}
      feedback={feedback}
      status={status}
      failures={failures}
      open={vi.fn()}
    />,
  );
  return html
    .split("<button")
    .slice(1)
    .map((card) =>
      [...card.matchAll(/<(?:strong|span)[^>]*>([^<]*)</g)].map(
        ([, text]) => text,
      ),
    );
}

test("the overview says what waits and since when", () => {
  expect(
    cards([ada, waiting("bob", second), waiting("cleo", first)], {
      cases: [
        opened("done", first),
        opened("waitingForPlayer", second, second + 60),
        opened("new", second + 30),
      ],
    }),
  ).toEqual([
    [
      "Sign-ups",
      "2 people wait for your decision",
      `The first since ${clock.format(first * 1000)}`,
    ],
    [
      "Feedback",
      "2 open cases",
      `The oldest from ${clock.format(second * 1000)}`,
    ],
    ["Storage", "1 GB of 10 GB given to accounts", "512 MB used by 1 account"],
  ]);
});

test("the overview says when nothing waits", () => {
  expect(cards([ada, { ...ada, id: "eve" }], { cases: [] })).toEqual([
    ["Sign-ups", "Nobody waits for your decision"],
    ["Feedback", "No open cases"],
    ["Storage", "1 GB of 10 GB given to accounts", "1 GB used by 2 accounts"],
  ]);
});

test("the overview names no date when one of those who wait has none", () => {
  const [signUps] = cards([waiting("bob", second), waiting("old")], {
    cases: [],
  });
  expect(signUps).toEqual(["Sign-ups", "2 people wait for your decision"]);
});

test("the overview says when the server could not read all feedback", () => {
  const warning = "Some feedback is hidden because its file is damaged.";
  expect(cards([ada], { cases: [], warning })[1]).toEqual([
    "Feedback",
    "No open cases",
    warning,
  ]);
});

test("the overview leaves out what the server did not answer", () => {
  expect(cards([ada], undefined).map(([name]) => name)).toEqual([
    "Sign-ups",
    "Storage",
  ]);
});

test("the card of the server warns when the disk cannot hold what accounts may store", () => {
  const disk = { totalBytes: 200 * 1024 ** 3, freeBytes: 9.5 * 1024 ** 3 };
  const status = { version: "0.5.0", started: first, disk };
  // Ada uses 0.5 GB of the 10 GB that all accounts may store.
  expect(cards([ada], undefined, status).at(-1)).toEqual([
    "Server",
    `Version 0.5.0, running since ${clock.format(first * 1000)}`,
    "9.5 GB of 200 GB free on the disk",
  ]);
  const full = { ...status, disk: { ...disk, freeBytes: 9.4 * 1024 ** 3 } };
  expect(cards([ada], undefined, full).at(-1)).toEqual([
    "Server",
    "The disk is too small for the 10 GB that accounts may store",
    "9.4 GB of 200 GB free on the disk",
  ]);
});

test("the card of the errors counts only the last seven days", () => {
  const failure = (week: number, last: number): ErrorCount => ({
    kind: "request",
    week,
    count: 9,
    first,
    last,
  });
  const card = (...failures: ErrorCount[]) =>
    cards([ada], undefined, undefined, failures).at(-1);
  expect(card()).toEqual(["Errors", "None in the last 7 days"]);
  expect(card(failure(0, first))).toEqual([
    "Errors",
    "None in the last 7 days",
  ]);
  expect(card(failure(1, second))).toEqual([
    "Errors",
    "1 in the last 7 days",
    `The last on ${clock.format(second * 1000)}`,
  ]);
  expect(card(failure(2, first), failure(3, second))).toEqual([
    "Errors",
    "5 in the last 7 days",
    `The last on ${clock.format(second * 1000)}`,
  ]);
});
