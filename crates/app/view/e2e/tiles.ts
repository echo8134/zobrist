import { isDeepStrictEqual } from "node:util";
import { browser, expect } from "@wdio/globals";

export type Rectangle = { x: number; y: number; width: number; height: number };
export type Tiles = Record<string, Rectangle>;

// A face can be a section with a name of its own, so a tile is a section of the layer itself.
const tileSections = "main > div > div > section[aria-label]";

export const tile = (name: string, app: WebdriverIO.Browser = browser) =>
  app.$(`main > div > div > section[aria-label="${name}"]`);
export const title = (name: string, app: WebdriverIO.Browser = browser) =>
  app.$("main").$(`button=${name}`);
export const menu = (app: WebdriverIO.Browser = browser) =>
  app.$('main [role="menu"]');
// The menu row of a board tab also holds the line that says what was copied.
export const status = (app: WebdriverIO.Browser = browser) =>
  app.$("main output:last-of-type");

export async function choose(
  menuName: string,
  entryName: string,
  app: WebdriverIO.Browser = browser,
) {
  await title(menuName, app).click();
  await menu(app).$(`aria/${entryName}`).click();
  await expect(menu(app)).not.toExist();
}

/** The entries of the open menu, with `---` for a separator. */
export const listed = (app: WebdriverIO.Browser = browser) =>
  menu(app)
    .$$('[role="menuitem"], [role="menuitemcheckbox"], hr')
    .map(async (each) =>
      (await each.getTagName()) === "hr" ? "---" : each.getText(),
    );

// The test code has no types of the window, so a script is a string and its answer has no type.
export async function inWindow<Answer>(
  app: WebdriverIO.Browser,
  script: string,
  ...values: string[]
) {
  const answer: unknown = await app.execute(script, ...values);
  return answer as Answer;
}

/** The tiles that the page shows. A tile that a mode hides has no box and does not count. */
export const tiles = (app: WebdriverIO.Browser = browser) =>
  inWindow<Tiles>(
    app,
    `return Object.fromEntries(
      [...document.querySelectorAll(arguments[0])].flatMap((tile) => {
        const { x, y, width, height } = tile.getBoundingClientRect();
        return width > 0
          ? [[tile.getAttribute("aria-label"), { x, y, width, height }]]
          : [];
      }),
    );`,
    tileSections,
  );
/** A tile glides to its place, so the rectangles are right only after the glide. */
export async function expectTiles(
  expected: Tiles,
  app: WebdriverIO.Browser = browser,
) {
  await app
    .waitUntil(async () => isDeepStrictEqual(await tiles(app), expected))
    .catch(() => undefined);
  expect(await tiles(app)).toEqual(expected);
}

export const rectangleOf = (
  selector: string,
  app: WebdriverIO.Browser = browser,
) =>
  inWindow<Rectangle>(
    app,
    `const { x, y, width, height } = document.querySelector(arguments[0]).getBoundingClientRect();
    return { x, y, width, height };`,
    selector,
  );
