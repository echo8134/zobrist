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
import { sitePages } from "../web/pages";

vi.mock("./list", () => import("./webList"));

test("the web app offers the tiles that work there and no comparison of databases", () => {
  expect(Object.keys(kinds)).toEqual([
    "Board",
    "Notation",
    "Engine",
    "Database",
    "Comments",
  ]);
  const asked: TileKind[] = ["Comments", "Engine", "Database"];
  expect(asked.filter((kind) => mayAdd(startTiling, kind))).toEqual([
    "Comments",
    "Engine",
    "Database",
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

test("the icon bar of the web app names only pages that work there", () => {
  const parts = { user: "", feedback: "", privacy: false };
  expect(entries(sitePages({ ...parts, administration: false }))).toEqual([
    "Files",
    "Feedback",
    "User",
    "Settings",
  ]);
  expect(entries(sitePages({ ...parts, administration: "Accounts" }))).toEqual([
    "Files",
    "Administration",
    "Feedback",
    "User",
    "Settings",
  ]);
});

test("the phone view stands without the engine that the web app leaves out", () => {
  expect(renderToStaticMarkup(<Phone inBrowser />)).toContain("<main");
});
