import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { type Case, client } from "./api";
import { CaseList, type Filter, filtered } from "./Cases";

const jose = { id: "workos:1", name: "José", email: "jose@example.test" };
const ada = { id: "ada", name: "Ada" };
const flips: Case = {
  number: 12,
  state: "waitingForPlayer",
  notes: "Only in Safari?",
  messages: [
    {
      id: "1766671100-0123abcd",
      account: ada,
      time: 1_766_671_100,
      app: "desktop",
      version: "0.6.0",
      text: "It flips.",
      notEmailed: true,
    },
    {
      id: "1766671200-0123abcd",
      account: jose,
      time: 1_766_671_200,
      app: "web",
      text: "The <board> flips.\nOn a phone.",
    },
  ],
};
const engine: Case = {
  number: 3,
  state: "new",
  notes: "",
  messages: [
    {
      id: "1766671000-0123abcd",
      account: ada,
      time: 1_766_671_000,
      app: "desktop",
      text: "The engine stops.",
    },
  ],
};
const thanks: Case = { ...engine, number: 1, state: "done" };
const cases = [flips, engine, thanks];
const list = (cases: Case[]) =>
  renderToStaticMarkup(
    <CaseList
      cases={cases}
      busy={false}
      save={vi.fn()}
      move={vi.fn()}
      remove={vi.fn()}
    />,
  );

test("an administrator first sees the open cases with their messages and notes", () => {
  const page = list(cases);
  expect(page).toContain(
    "2 of 3 cases shown. A case goes with its notes a year after its newest message.",
  );
  const [first, second, ...others] = page.split('<li class="case">').slice(1);
  expect(others).toEqual([]);
  expect(first).toContain(">Case 12<");
  expect(first).toContain(
    '<option value="waitingForPlayer" selected="">Waiting for player</option>',
  );
  expect(first).toContain(">Only in Safari?</textarea>");
  const [, own, joined] = first?.split("<article>") ?? [];
  expect(own).toContain(">Ada</button><span>ada</span>");
  expect(own).toContain(">Desktop 0.6.0<");
  expect(own).toContain(">Not emailed<");
  expect(joined).toContain(">José</button><span>jose@example.test</span>");
  expect(joined).toContain(">Web<");
  expect(joined).toContain('dateTime="2025-12-25T14:00:00.000Z"');
  expect(joined).toContain("The &lt;board&gt; flips.\nOn a phone.");
  expect(joined).not.toContain("Not emailed");
  // A message that is alone already has a case of its own.
  expect(first).toContain(">To a new case<");
  expect(second).toContain(">Case 3<");
  expect(second).not.toContain(">To a new case<");
});

test("a message without a name shows only its day", () => {
  const unnamed: Case = {
    ...engine,
    messages: [
      {
        id: "0123456789abcdef",
        time: 20_447 * 86_400,
        app: "web",
        text: "Hello",
      },
    ],
  };
  const page = list([unnamed]);
  expect(page).toContain(">Without a name</strong>");
  expect(page).toContain(">Dec 25, 2025</time>");
  // Nothing else deletes it, while the others go with their account.
  expect(page).toContain(">Delete</button>");
  expect(list(cases)).not.toContain(">Delete</button>");
  const filter: Filter = { state: "all", app: "all", term: "hello" };
  expect(filtered([unnamed], filter)).toEqual([unnamed]);
  expect(filtered([unnamed], { ...filter, sender: ada })).toEqual([]);
});

test("without any feedback the page says so", () => {
  expect(list([])).toContain("No feedback yet.");
});

test("the filters combine status, app, sender, and a number or words", () => {
  const numbers = (filter: Partial<Filter>) =>
    filtered(cases, { state: "all", app: "all", term: "", ...filter }).map(
      ({ number }) => number,
    );
  expect(numbers({})).toEqual([12, 3, 1]);
  expect(numbers({ state: "open" })).toEqual([12, 3]);
  expect(numbers({ state: "waitingForPlayer" })).toEqual([12]);
  expect(numbers({ state: "done" })).toEqual([1]);
  expect(numbers({ app: "web" })).toEqual([12]);
  expect(numbers({ term: "12" })).toEqual([12]);
  expect(numbers({ term: " #3 " })).toEqual([3]);
  expect(numbers({ term: "safari" })).toEqual([12]);
  expect(numbers({ term: " jose " })).toEqual([12]);
  expect(numbers({ term: "EXAMPLE.test" })).toEqual([12]);
  expect(numbers({ term: "engine", state: "new" })).toEqual([3]);
  expect(numbers({ term: "engine", app: "web" })).toEqual([]);
  expect(numbers({ sender: jose })).toEqual([12]);
  expect(numbers({ sender: ada })).toEqual([12, 3, 1]);
  // One message has to fit both. Ada wrote from the desktop only.
  expect(numbers({ sender: ada, app: "web" })).toEqual([]);
});

test("a change names its case, and a message goes into a case or gets its own", async () => {
  const request = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async () => Response.json({ cases }));
  try {
    const api = client("code", vi.fn());
    await api.changeCase(12, { state: "done", notes: "Fixed" });
    await api.moveMessage("1766671000-0123abcd", 12);
    await api.moveMessage("1766671000-0123abcd");
    await api.deleteMessage(12, "0123456789abcdef");
    const calls = request.mock.calls.map(([url, options]) => [
      url,
      options?.method,
      options?.body,
    ]);
    expect(calls).toEqual([
      ["/api/admin/cases/12", "PUT", '{"state":"done","notes":"Fixed"}'],
      ["/api/admin/cases/12/messages/1766671000-0123abcd", "PUT", undefined],
      ["/api/admin/cases", "POST", '{"message":"1766671000-0123abcd"}'],
      ["/api/admin/cases/12/messages/0123456789abcdef", "DELETE", undefined],
    ]);
  } finally {
    request.mockRestore();
  }
});
