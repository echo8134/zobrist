import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { Answered, Site } from "../component";
import { IconBar } from "../frame/IconBar";
import {
  compareTiles,
  kinds,
  mayAdd,
  startTiling,
  type TileKind,
} from "../frame/tiles";
import { Phone } from "../phone/Phone";
import { client, type User } from "../web/api";
import { administration, sitePages, user } from "../web/pages";

vi.mock("./list", () => import("./webList"));

test("the web app offers no tile of a component that it leaves out", () => {
  expect(Object.keys(kinds)).toEqual(["Board", "Notation", "Comments"]);
  const asked: TileKind[] = ["Comments", "Engine", "Database"];
  expect(asked.filter((kind) => mayAdd(startTiling, kind))).toEqual([
    "Comments",
  ]);
  expect(compareTiles(startTiling)).toBeUndefined();
});

function entries(site: ComponentProps<typeof Site>["value"]) {
  const command = vi.fn();
  const bar = renderToStaticMarkup(
    <Answered value={() => false}>
      <Site value={site}>
        <IconBar
          open
          currentPage="Home"
          assistantOpen={false}
          onAssistant={command}
          onChoose={command}
          onOpen={command}
          onDrag={command}
          onDrop={command}
          onCancelDrag={command}
        />
      </Site>
    </Answered>,
  );
  const labels = [...bar.matchAll(/<button[^>]* aria-label="([^"]+)"/g)];
  return labels.map((match) => match[1]);
}

const account = {
  id: "ann",
  name: "Ann",
  email: "ann@example.com",
  tier: "free",
  usedBytes: 0,
  administrator: false,
  state: "active",
  storageBytes: 1024,
  collections: [],
} satisfies User;

function siteOf(administrator: boolean) {
  return sitePages({
    api: client({ nonce: "abc", expiresAt: 0 }, vi.fn()),
    account: { ...account, administrator },
    signingOut: { start: vi.fn(), busy: false, notice: "" },
    feedback: "",
    privacy: false,
  });
}

test("the icon bar of the web app names only pages that work there, and Administration only for administrators", () => {
  expect(entries(siteOf(false))).toEqual([
    "Files",
    "Feedback",
    "User",
    "Settings",
  ]);
  expect(entries(siteOf(true))).toEqual([
    "Files",
    "Administration",
    "Feedback",
    "User",
    "Settings",
  ]);
});

test("User and Administration leave when they are out of sight, so that opening them asks the server again", () => {
  const drawn = (active: boolean) =>
    [user, administration].map(({ page: { view: View } }) =>
      renderToStaticMarkup(
        <Site value={siteOf(true)}>
          <View app={{} as never} active={active} />
        </Site>,
      ),
    );
  expect(drawn(false)).toEqual(["", ""]);
  const [userPage, administrationPage] = drawn(true);
  expect(userPage).toContain("Signed in as <bdi>Ann</bdi>");
  expect(administrationPage).toContain("Accounts</button>");
});

test("the phone view stands without the engine that the web app leaves out", () => {
  expect(renderToStaticMarkup(<Phone inBrowser />)).toContain("<main");
});
