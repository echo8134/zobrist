import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import type { LogPage } from "./api";
import { type LogFilter, LogList } from "./Log";

const time = 1_766_671_200;
const page: LogPage = {
  entries: [
    {
      time,
      by: "falk",
      kind: "looked",
      account: "workos:1",
      reason: "support",
    },
    { time, by: "falk", kind: "emailsOff" },
    { time, by: "falk", kind: "emailsOn", to: "team@example.test" },
    {
      time,
      by: "falk",
      kind: "deleted",
      account: `workos:${"3f4a9c01".repeat(8)}`,
    },
    { time, by: "falk", kind: "blocked", account: "workos:1" },
    {
      time,
      by: "falk",
      kind: "storageChanged",
      account: "workos:1",
      storageBytes: 512 * 1024 ** 2,
    },
    {
      time,
      by: "falk",
      kind: "activated",
      account: "workos:1",
      storageBytes: 1024 ** 3,
    },
    {
      time,
      by: "falk",
      kind: "tierChanged",
      account: "workos:1",
      tier: "plus",
    },
    { time, by: "falk", kind: "uninvited", email: "new@example.test" },
    {
      time,
      by: "falk",
      kind: "invited",
      email: "new@example.test",
      storageBytes: 1024 ** 3,
    },
    { time, by: "workos:1", kind: "signedIn" },
    { time, by: "gone", kind: "signedUp" },
  ],
  people: [
    { id: "falk", name: "Falk" },
    { id: "workos:1", name: "José", email: "jose@example.test" },
  ],
  more: false,
};

function lines(filter?: LogFilter, shown = page) {
  const html = renderToStaticMarkup(
    <LogList page={shown} {...(filter && { initial: filter })} />,
  );
  return {
    html,
    texts: html
      .split("<li>")
      .slice(1)
      .map((line) =>
        line
          .split(/<\/(?:strong|span)>/)
          .map((part) => part.split(/<[^>]*>/).join(""))
          .join(" | "),
      ),
  };
}

test("each entry says who did what to whom", () => {
  const { html, texts } = lines();
  expect(texts.map((text) => text.replace(/ \| [^|]*$/, ""))).toEqual([
    "Falk | looked at what José used, to help | falk",
    "Falk | turned off emails | falk",
    "Falk | turned on emails to team@example.test | falk",
    "Falk | deleted the account workos:3f4a9c01… | falk",
    "Falk | blocked José | falk",
    "Falk | changed the storage of José to 512 MB | falk",
    "Falk | gave José access with 1 GB | falk",
    "Falk | changed the plan of José to Plus | falk",
    "Falk | removed the account for new@example.test before its first sign-in | falk",
    "Falk | created an account for new@example.test with 1 GB | falk",
    "José | signed in | jose@example.test",
    "gone | signed up | gone",
  ]);
  expect(html).toContain('dateTime="2025-12-25T14:00:00.000Z"');
  expect(html).toContain("12 of 12 shown");
});

test("changes of the engine time show hours and minutes", () => {
  const by = "falk";
  const kind = "engineTimeChanged";
  const account = "workos:1";
  const engine: LogPage = {
    ...page,
    entries: [
      { time, by, kind, account, from: 5430, to: 59 },
      { time, by, kind, account, from: 0, to: 36_000 },
      { time, by, kind, account, from: 3600, to: 0 },
      { time, by, kind: "engineLimitChanged", seconds: 90_000 },
      { time, by, kind: "emailsOff" },
    ],
  };
  const { html, texts } = lines({ kind: "Engine", term: "" }, engine);
  expect(texts.map((text) => text.split(" | ")[1])).toEqual([
    "changed the engine time of José from 1 h 30 min to less than a minute",
    "changed the engine time of José from 0 min to 10 h",
    "took the engine away from José, with 1 h left",
    "changed the engine time of all accounts together to 25 h a month",
  ]);
  expect(html).toContain("4 of 5 shown");
});

test("the log is filtered by kind and by the people an entry names", () => {
  const status = (filter: LogFilter) =>
    lines(filter).html.match(/role="status">([^<]*)</)?.[1];
  expect(status({ kind: "Sign-ins", term: "" })).toBe("2 of 12 shown");
  expect(status({ kind: "Accounts", term: "" })).toBe("7 of 12 shown");
  expect(status({ kind: "Looks into accounts", term: "" })).toBe(
    "1 of 12 shown",
  );
  expect(status({ kind: "Email", term: "" })).toBe("2 of 12 shown");
  expect(status({ kind: "All", term: " jose " })).toBe("6 of 12 shown");
  expect(status({ kind: "All", term: "3f4a9c013f4a9c01" })).toBe(
    "1 of 12 shown",
  );
  expect(status({ kind: "All", term: "jose@example" })).toBe("6 of 12 shown");
  expect(status({ kind: "Sign-ins", term: "falk" })).toBe("0 of 12 shown");
});

test("an entry about an address names the account that has replaced it", () => {
  const entry = { time, by: "falk", email: "workos:1" };
  const entries: LogPage["entries"] = [
    { ...entry, kind: "uninvited" },
    { ...entry, kind: "invited", storageBytes: 1024 ** 3 },
  ];
  const filter: LogFilter = { kind: "All", term: "jose@example" };
  const { texts } = lines(filter, { ...page, entries });
  expect(texts.map((text) => text.replace(/ \| [^|]*$/, ""))).toEqual([
    "Falk | removed the account for José before its first sign-in | falk",
    "Falk | created an account for José with 1 GB | falk",
  ]);
});

test("a long log says that older entries are missing", () => {
  expect(lines(undefined, { ...page, more: true }).html).toContain(
    "12 of the newest 12 shown",
  );
  expect(lines(undefined, { ...page, entries: [] }).html).toContain(
    "No entries yet.",
  );
});

test("the log says how many deletions the server repeated after a restore", () => {
  const repeated = {
    time,
    by: "The server",
    kind: "deletionsRepeated",
  } as const;
  const { texts } = lines(
    { kind: "Accounts", term: "" },
    {
      ...page,
      entries: [
        { ...repeated, accounts: 1, messages: 4, training: 2 },
        { ...repeated, accounts: 1, messages: 0, training: 0 },
      ],
    },
  );
  expect(texts.map((text) => text.replace(/ \| [^|]*$/, ""))).toEqual([
    "The server | repeated 7 deletions after a backup was restored | The server",
    "The server | repeated 1 deletion after a backup was restored | The server",
  ]);
});

test("the log says when the plans change and who follows them", () => {
  const { texts } = lines(
    { kind: "Accounts", term: "" },
    {
      ...page,
      entries: [
        {
          time,
          by: "falk",
          kind: "storageChanged",
          account: "workos:1",
          storageBytes: 2 * 1024 ** 3,
          byPlan: true,
        },
        {
          time,
          by: "falk",
          kind: "limitsChanged",
          freeBytes: 256 * 1024 ** 2,
          plusBytes: 2 * 1024 ** 3,
          totalBytes: 10 * 1024 ** 3,
        },
      ],
    },
  );
  expect(texts.map((text) => text.replace(/ \| [^|]*$/, ""))).toEqual([
    "Falk | changed the storage of José to the limit of the plan, 2 GB | falk",
    "Falk | changed the storage to 256 MB for Free, 2 GB for Plus and 10 GB for all accounts | falk",
  ]);
});

test("the log names the case of a deleted message", () => {
  const entries: LogPage["entries"] = [
    { time, by: "falk", kind: "feedbackDeleted", case: 12 },
  ];
  const { texts } = lines({ kind: "Feedback", term: "" }, { ...page, entries });
  expect(texts[0]).toContain(
    "Falk | deleted a message without a name from case 12 | falk",
  );
});
