import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import type { Tab } from "../board/tabs";
import { Answered, Site } from "../component";
import { components } from "../components/list";
import { RecordActivity } from "../controls/activityEvents";
import { Phone, phoneFaces } from "./Phone";

vi.mock("../ipc", async (original) => ({
  ...(await original<typeof import("../ipc")>()),
  ask: vi.fn(() => new Promise(() => {})),
}));
// Static markup has no events, so the handler of the last rendered button stands in for a click.
const clicks = vi.hoisted(() => new Map<string, () => void>());
vi.mock("../controls/IconButton", async (original) => {
  const { IconButton } =
    await original<typeof import("../controls/IconButton")>();
  return {
    IconButton: (properties: Parameters<typeof IconButton>[0]) => {
      clicks.set(properties.name, properties.onClick as () => void);
      return IconButton(properties);
    },
  };
});
// Static markup runs no effect that opens a game, so the phone starts with this one.
vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  const tab = {
    game: 7,
    picture: {
      place: [0],
      tags: [{ name: "White", value: "Ada" }],
      notation: [],
      startComments: [],
      revision: 1,
      editRevision: 1,
      legalMoves: [],
      fen: "8/8/8/8/8/8/4k3/7K w - - 0 1",
    } as Partial<Tab["picture"]> as Tab["picture"],
    bottomSide: "white",
    gameData: "closed",
  } satisfies Tab;
  return {
    ...react,
    useState: (initial: unknown) =>
      react.useState(
        initial && typeof initial === "object" && "shownTab" in initial
          ? { tabs: [tab], page: "Home", shownTab: 7 }
          : initial,
      ),
  };
});

/** The header with its class, then each button and region that the player finds. */
function drawn(phone: React.ReactNode) {
  const markup = renderToStaticMarkup(phone);
  const bar = markup.slice(0, markup.indexOf("</header>"));
  const [, below = ""] = markup.split('aria-label="Below the board"');
  const [choices = ""] = below.split("</fieldset>");
  return {
    markup,
    bar: [...bar.matchAll(/<button[^>]* aria-label="([^"]+)"/g)].map(
      ([, name]) => name,
    ),
    below: [...choices.matchAll(/<button[^>]*>([^<]+)</g)].map(
      ([, name]) => name,
    ),
  };
}

// A new face of the desktop reaches the phone only on purpose.
test("a phone shows the engine and the notation of the desktop", () => {
  expect(phoneFaces).toEqual(["Engines", "Notation"]);
  const faces = components.flatMap((component) =>
    "beside" in component ? [component.name as string] : [],
  );
  expect(faces).toEqual(expect.arrayContaining([...phoneFaces]));
});

test("the app for phones keeps all of its controls and gets none of the web app", () => {
  const { markup, bar, below } = drawn(<Phone />);
  expect(bar).toEqual(["Databases", "Save", "Undo", "Redo", "New game"]);
  expect(below).toEqual(["Notation", "Position search"]);
  expect(markup).toContain('aria-label="Engine');
  expect(markup).toContain('aria-label="Turn the board"');
  expect(markup).not.toContain("sideways");
});

test("a browser shows what the web app can answer for the account", () => {
  const web = [
    "SaveGameAs",
    "GetFileCollection",
    "SearchCloudPosition",
    "RestorePgnState",
  ];
  const { markup, bar, below } = drawn(
    <Answered value={(type) => web.includes(type)}>
      <Phone inBrowser />
    </Answered>,
  );
  expect(bar).toEqual(["Files", "Save", "Undo", "Redo", "More"]);
  expect(below).toEqual(["Notation", "Cloud"]);
  expect(markup).toContain("sideways");
});

test("a browser that can save but not list the saved games has no page for them", () => {
  const { bar } = drawn(
    <Answered value={(type) => type === "SaveGameAs"}>
      <Phone inBrowser />
    </Answered>,
  );
  expect(bar).toEqual(["Save", "Undo", "Redo", "More"]);
});

test("a browser without an account has no way to files or the Cloud", () => {
  const { bar, below } = drawn(
    <Answered value={() => false}>
      <Phone inBrowser />
    </Answered>,
  );
  expect(bar).toEqual(["Undo", "Redo", "More"]);
  expect(below).toEqual([]);
});

test("the website puts the account at the end of the header, the only way to sign out on a phone", () => {
  const { bar } = drawn(
    <Site value={{ pages: { Feedback: "" }, settings: {} }}>
      <Phone inBrowser />
    </Site>,
  );
  expect(bar.at(-1)).toBe("Account");
});

test("the pages and buttons of the phone are told to the app around it", () => {
  const record = vi.fn();
  vi.stubGlobal("history", { pushState: vi.fn() });
  drawn(
    <RecordActivity value={record}>
      <Site value={{ pages: { Feedback: "" }, settings: {} }}>
        <Phone inBrowser />
      </Site>
    </RecordActivity>,
  );
  for (const name of ["Files", "Account", "Turn the board"])
    clicks.get(name)?.();
  vi.unstubAllGlobals();
  expect(record.mock.calls).toEqual([
    [{ kind: "opened", page: "files" }],
    [{ kind: "opened", page: "user" }],
    [{ kind: "clicked", button: "flip-board" }],
  ]);
});
