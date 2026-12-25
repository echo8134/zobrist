import { type ComponentProps, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import type { PageApp } from "../../component";
import type { CloudCopy } from "../../generated/CloudCopy";
import type { CloudCopyDownload } from "../../generated/CloudCopyDownload";
import type { CloudOffer } from "../../generated/CloudOffer";
import type { CloudOffers } from "../../generated/CloudOffers";
import { CloudCopyList, placeDetail } from "./CloudCopies";

vi.mock("../../ipc", () => ({ ask: vi.fn(), errorText: String }));

type State = ComponentProps<typeof CloudCopyList>["state"];

const file = {
  sha256: "0".repeat(64),
  date: "2026-12-01",
  bytes: 10_465_207_025,
  formatVersion: 3,
  games: 13_479_082,
  notice:
    "Synthetic Archive\nhttps://lumbrasgigabase.com/\nLicense: CC BY-NC 4.0, https://creativecommons.org/licenses/by-nc/4.0/\nMore: https://example.org/",
};
const offer: CloudOffer = {
  collection: "archive",
  name: "Zobrist Complete",
  file,
  readable: true,
};
const blank: State = {
  copies: [],
  offers: undefined,
  asking: false,
  active: undefined,
  errors: {},
  problem: undefined,
};
const intro =
  "Saves a whole database on your computer. You can open and search it without internet.";

function shown(state: Partial<State>) {
  const markup = renderToStaticMarkup(
    createElement(CloudCopyList, {
      state: { ...blank, ...state },
      app: {} as PageApp,
    }),
  );
  return {
    markup,
    texts: markup
      .replaceAll(/<\/(p|h2|h3|small|span)>/g, "\n")
      .replaceAll(/<button[^>]*>.*?<\/button>/g, "")
      .replaceAll(/<[^>]+>/g, "")
      .trim()
      .split("\n"),
    buttons: [...markup.matchAll(/<button([^>]*)>([^<]*)</g)].map(
      ([, attributes, name]) =>
        attributes?.includes("disabled") ? `(${name})` : name,
    ),
  };
}

test("the place is only listed with something to download or with a copy", () => {
  const detail = (state: Partial<State>) => placeDetail({ ...blank, ...state });
  expect(detail({})).toBeUndefined();
  expect(detail({ offers: { type: "Offered", offers: [] } })).toBeUndefined();
  for (const refusal of ["Unavailable", "SignedOut", "SignInUnused"] as const)
    expect(detail({ offers: { type: "Refused", refusal } })).toBeUndefined();
  expect(detail({ offers: { type: "Offered", offers: [offer] } })).toBe(
    "For use without internet",
  );
});

test("an offer names its size, date and credit before the download", () => {
  const offers: CloudOffers = { type: "Offered", offers: [offer] };
  const { markup, texts, buttons } = shown({ offers });
  expect(texts.slice(0, 6)).toEqual([
    "Zobrist databases",
    intro,
    "Zobrist Complete",
    "13,479,082 games · 10.5 GB · 1 December 2026",
    "Synthetic Archive",
    "https://lumbrasgigabase.com/",
  ]);
  expect(buttons).toEqual(["Choose place…", "Download"]);
  // Only the known addresses are links.
  expect(
    [...markup.matchAll(/<a href="([^"]+)"[^>]*>([^<]+)</g)].map((link) =>
      link.slice(1),
    ),
  ).toEqual([
    ["https://lumbrasgigabase.com/", "https://lumbrasgigabase.com/"],
    [
      "https://creativecommons.org/licenses/by-nc/4.0/",
      "https://creativecommons.org/licenses/by-nc/4.0/",
    ],
  ]);

  const newer = shown({
    offers: { type: "Offered", offers: [{ ...offer, readable: false }] },
  });
  expect(newer.texts).toContain("Update Zobrist to download this database.");
  expect(newer.buttons).toEqual([]);

  const failed = shown({ offers, errors: { archive: "No room." } });
  expect(failed.markup).toMatch(/<p role="alert"[^>]*>No room\.</);
  expect(shown({ offers, active: { collection: "other" } }).buttons).toEqual([
    "(Choose place…)",
    "(Download)",
  ]);
});

test.each<
  [
    Partial<CloudCopyDownload>,
    string,
    State["active"],
    (string | undefined)[],
    string[],
  ]
>([
  [
    { stage: "Loading" },
    "Downloading 31%",
    { collection: "archive" },
    ["Downloading 31% · 3.2 GB of 10.5 GB"],
    ["Pause", "Cancel download…"],
  ],
  [
    { stage: "Waiting" },
    "Downloading 31%",
    { collection: "archive" },
    ["No connection, trying again · 3.2 GB of 10.5 GB"],
    ["Pause", "Cancel download…"],
  ],
  [
    { stage: "Checking" },
    "Downloading 31%",
    { collection: "archive" },
    ["Checking the file 31%"],
    ["Pause", "Cancel download…"],
  ],
  [
    { stage: "Paused", message: "The disk is full." },
    "Paused at 31%",
    undefined,
    ["Paused · 3.2 GB of 10.5 GB", "The disk is full."],
    ["Continue", "Cancel download…"],
  ],
  [
    { stage: "Paused" },
    "Paused at 31%",
    { collection: "archive" },
    ["Starting…"],
    ["(Continue)", "Cancel download…"],
  ],
])("a download shows %j", (change, detail, active, expected, actions) => {
  const state: Partial<State> = {
    // A download needs no answer of the server to be shown.
    offers: { type: "Refused", refusal: "SignedOut" },
    active,
    copies: [
      {
        collection: "archive",
        name: "Zobrist Complete",
        path: "/games/Complete.zobrist",
        installed: null,
        changed: false,
        download: {
          file,
          stage: "Loading",
          received: 3_249_000_000,
          message: null,
          ...change,
        },
      },
    ],
  };
  const { markup, texts, buttons } = shown(state);
  expect(texts.slice(4, 4 + expected.length)).toEqual(expected);
  expect(buttons).toEqual([...actions, "Try again"]);
  expect(placeDetail({ ...blank, ...state })).toBe(detail);
  expect(markup).toContain('value="3249000000" max="10465207025"');
});

const finished: CloudCopy = {
  collection: "archive",
  name: "Zobrist Complete",
  path: "/games/Complete.zobrist",
  installed: file,
  changed: false,
  download: null,
};

test("a finished copy opens from its place and keeps its credit", () => {
  const { texts, buttons } = shown({
    offers: { type: "Offered", offers: [offer] },
    copies: [finished],
  });
  expect(texts.slice(2, 6)).toEqual([
    "Zobrist Complete",
    "13,479,082 games · 10.5 GB · 1 December 2026",
    "Saved as /games/Complete.zobrist",
    "Synthetic Archive",
  ]);
  expect(buttons).toEqual([
    "Show in folder",
    "Open database",
    "Remove from this computer…",
  ]);
});

test("a newer version is offered with its size, and a changed copy stays", () => {
  const newer = {
    ...offer,
    file: {
      ...file,
      sha256: "1".repeat(64),
      date: "2027-01-05",
      games: 13_600_000,
    },
  };
  const update = (change: Partial<CloudCopy>, offer = newer) =>
    shown({
      offers: { type: "Offered", offers: [offer] },
      copies: [{ ...finished, ...change }],
    });
  const line = "Newer version: 13,600,000 games · 10.5 GB · 5 January 2027";
  const stays =
    "Your copy has changed since the download. It stays in Files, and the newer version is saved beside it.";
  expect(update({}).texts).toContain(line);
  expect(update({}).texts).not.toContain(stays);
  expect(update({}).buttons).toContain("Update");
  expect(update({ changed: true }).texts).toContain(stays);

  const unreadable = update({}, { ...newer, readable: false });
  expect(unreadable.texts).toContain(
    "Update Zobrist to download the newer version.",
  );
  expect(unreadable.buttons).not.toContain("Update");

  const loading = update({
    download: {
      file: newer.file,
      stage: "Loading",
      received: 0,
      message: null,
    },
  });
  expect(loading.texts).toContain(
    "Your earlier copy stays usable until the new one is checked.",
  );
  expect(loading.buttons).toEqual(["Pause", "Cancel download…"]);
});
