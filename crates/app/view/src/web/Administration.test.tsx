import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { EmailSettings } from "./Administration";
import { client } from "./api";
import { type Draft, FeedbackForm, send } from "./Feedback";

test("feedback can be sent once it has text of a length that the server accepts", () => {
  const form = (text: string) =>
    renderToStaticMarkup(
      <FeedbackForm
        api={client("code", vi.fn())}
        draft={{ text }}
        setDraft={vi.fn()}
      />,
    );
  const off = /<button[^>]* disabled=""[^>]*>Send<\/button>/;
  expect(form(" \n ")).toMatch(off);
  expect(form("Hello")).not.toMatch(off);
  // This piece takes two units in JavaScript and counts as one character on the server.
  expect(form("🨀".repeat(10_000))).not.toMatch(off);
  expect(form("a".repeat(10_001))).toMatch(off);
  expect(form("a".repeat(10_001))).toContain(
    "Your feedback has 10,001 characters. Shorten it to 10,000.",
  );
});

test("a form opened again during a slow send stays locked until the answer", async () => {
  let draft: Draft = { text: "" };
  const setDraft = (next: Draft) => {
    draft = next;
  };
  const api = client("code", vi.fn());
  // Every look at another page drops the form and shows a new one with the same draft.
  const reopened = () =>
    renderToStaticMarkup(
      <FeedbackForm api={api} draft={draft} setDraft={setDraft} />,
    );
  const request = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(
      Response.json({ error: "Try again tomorrow." }, { status: 429 }),
    )
    .mockResolvedValueOnce(Response.json(null));
  try {
    const refused = send(api, { text: "First" }, setDraft);
    expect(reopened()).toMatch(/<textarea[^>]* readOnly=""[^>]*>First</);
    expect(reopened()).toMatch(/<button[^>]* disabled=""[^>]*>Sending…</);
    await refused;
    expect(reopened()).toMatch(/<textarea(?![^>]*readOnly)[^>]*>First</);
    expect(reopened()).toContain("Try again tomorrow.");
    await send(api, draft, setDraft);
    expect(reopened()).toMatch(/<textarea(?![^>]*readOnly)[^>]*><\/textarea>/);
    expect(reopened()).toContain("Thank you. Your feedback is in.");
  } finally {
    request.mockRestore();
  }
});

test("a message without a name says what that means, and so does the next one", async () => {
  let draft: Draft = { text: "Hello", anonymous: true };
  const api = client("code", vi.fn());
  const page = () =>
    renderToStaticMarkup(
      <FeedbackForm api={api} draft={draft} setDraft={vi.fn()} />,
    );
  expect(page()).toContain("so nobody can answer you");
  expect(page()).not.toContain("The name and email address");
  const request = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json(null));
  try {
    await send(api, draft, (next) => {
      draft = next;
    });
    expect(page()).toContain("Your feedback arrives on the next day.");
    expect(page()).toMatch(/<input type="checkbox"[^>]* checked=""/);
  } finally {
    request.mockRestore();
  }
});

test("the browser names its app and hides the name on request", async () => {
  const request = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json(null));
  try {
    await client("code", vi.fn()).sendFeedback("Hello", true);
    expect(request.mock.calls.map(([, options]) => options?.body)).toEqual([
      '{"text":"Hello","app":"web","anonymous":true}',
    ]);
  } finally {
    request.mockRestore();
  }
});

test("the email settings show the address but hold no key", () => {
  const page = (destination: { to: string } | null) =>
    renderToStaticMarkup(
      <EmailSettings
        destination={destination}
        busy={false}
        start={vi.fn()}
        stop={vi.fn()}
      />,
    );
  const off = page(null);
  expect(off).toContain("Feedback is not emailed.");
  expect(off).toContain(">Turn on</button>");
  expect(off).not.toContain(">Turn off</button>");
  const on = page({ to: "team@example.test" });
  expect(on).toContain("Each new feedback is emailed to team@example.test.");
  expect(on).toContain(">Change</button>");
  expect(on).toContain(">Turn off</button>");
  expect(on).toMatch(
    /<input type="password"(?![^>]*value=)[^>]* name="key"[^>]*>/,
  );
});

test("email settings are sent once and turned off without a body", async () => {
  const request = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({ to: "team@example.test" }))
    .mockResolvedValueOnce(Response.json(null));
  try {
    const api = client("code", vi.fn());
    expect(await api.sendEmails("team@example.test", "re_1")).toEqual({
      to: "team@example.test",
    });
    expect(await api.stopEmails()).toBeNull();
    const calls = request.mock.calls.map(([url, options]) => [
      url,
      options?.method,
      options?.body,
    ]);
    expect(calls).toEqual([
      ["/api/admin/email", "PUT", '{"to":"team@example.test","key":"re_1"}'],
      ["/api/admin/email", "DELETE", undefined],
    ]);
  } finally {
    request.mockRestore();
  }
});
