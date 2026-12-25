import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { clock } from "./Accounts";
import type { ErrorPage } from "./api";
import { ErrorList } from "./Errors";

const lines = (page: ErrorPage) =>
  renderToStaticMarkup(<ErrorList page={page} />)
    .replace(/<a [^>]*>([^<]*)<\/a>/g, "$1")
    .split(/<[^>]*>/)
    .filter(Boolean);
const first = 1_766_584_800;
const last = 1_766_671_200;

test("the errors stand in the order in which they last happened", () => {
  expect(
    lines({
      sentry: true,
      errors: [
        { kind: "analysisSave", week: 0, count: 1, first, last: first },
        { kind: "browser", week: 1, count: 12, first, last },
      ],
    }),
  ).toEqual([
    "What failed for players in the last 90 days, the latest first. The times are full hours.",
    "The web page itself",
    "Failed 12 times, once in the last 7 days",
    `First on ${clock.format(first * 1000)}, last on ${clock.format(last * 1000)}`,
    "Saving an analysis",
    "Failed once, not in the last 7 days",
    `On ${clock.format(first * 1000)}`,
    "The details are in Sentry. It names no player either. The server can count errors of the web page only once an hour, so there may have been more.",
  ]);
});

test("the page says that errors of the web page are missing without Sentry", () => {
  expect(lines({ sentry: false, errors: [] })).toEqual([
    "Nothing failed in the last 90 days.",
    "Errors of the web page are missing here, because the server does not report to Sentry.",
  ]);
});
