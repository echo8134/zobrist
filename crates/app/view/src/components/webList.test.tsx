import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { Answered, type Component } from "../component";
import { IconBar } from "../frame/IconBar";
import {
  compareTiles,
  kinds,
  mayAdd,
  startTiling,
  type TileKind,
} from "../frame/tiles";
import { Phone } from "../phone/Phone";
import { components } from "./webList";

vi.mock("./list", () => import("./webList"));

test("the web app offers no tile of a component that it leaves out", () => {
  expect(Object.keys(kinds)).toEqual([
    "Board",
    "Notation",
    "Engine",
    "Comments",
  ]);
  const asked: TileKind[] = ["Comments", "Engine", "Database"];
  expect(asked.filter((kind) => mayAdd(startTiling, kind))).toEqual([
    "Comments",
    "Engine",
  ]);
  expect(compareTiles(startTiling)).toBeUndefined();
});

test("no page of the web app promises something for today that it cannot have", () => {
  const promising = (components as readonly Component[]).filter(
    ({ today }) => today,
  );
  expect(promising.map(({ name }) => name)).toEqual([]);
});

test("the icon bar of the web app names only pages that work there", () => {
  const command = vi.fn();
  const bar = renderToStaticMarkup(
    <Answered value={() => false}>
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
    </Answered>,
  );
  const labels = [...bar.matchAll(/<button[^>]* aria-label="([^"]+)"/g)];
  expect(labels.map((match) => match[1])).toEqual([
    "Files",
    "Tactics",
    "Feedback",
    "Settings",
  ]);
});

test("the phone view stands without the engine that the web app leaves out", () => {
  expect(renderToStaticMarkup(<Phone inBrowser />)).toContain("<main");
});
