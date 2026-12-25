import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import type { LogPage } from "./api";
import { type LogFilter, LogList } from "./Log";

const time = 1_766_671_200;
const page: LogPage = {
  entries: [
    { time, by: "falk", kind: "emailsOff" },
    { time, by: "falk", kind: "emailsOn", to: "team@example.test" },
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
    "Falk | turned off emails | falk",
    "Falk | turned on emails to team@example.test | falk",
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
  expect(html).toContain("10 of 10 shown");
});

test("the log is filtered by kind and by the people an entry names", () => {
  const status = (filter: LogFilter) =>
    lines(filter).html.match(/role="status">([^<]*)</)?.[1];
  expect(status({ kind: "Sign-ins", term: "" })).toBe("2 of 10 shown");
  expect(status({ kind: "Accounts", term: "" })).toBe("6 of 10 shown");
  expect(status({ kind: "Email", term: "" })).toBe("2 of 10 shown");
  expect(status({ kind: "All", term: " jose " })).toBe("5 of 10 shown");
  expect(status({ kind: "All", term: "jose@example" })).toBe("5 of 10 shown");
  expect(status({ kind: "Sign-ins", term: "falk" })).toBe("0 of 10 shown");
});

test("a long log says that older entries are missing", () => {
  expect(lines(undefined, { ...page, more: true }).html).toContain(
    "10 of the newest 10 shown",
  );
  expect(lines(undefined, { ...page, entries: [] }).html).toContain(
    "No entries yet.",
  );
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
