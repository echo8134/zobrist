import { browser } from "@wdio/globals";

type Target = ReturnType<typeof browser.$>;

/**
 * Checks what `read` answers until it is the expected text. `expect(element)` keeps the element
 * that it found first. A selector like `[aria-current="true"]` can still find the move before
 * while the view draws the new one, and the text of that move never changes.
 */
async function expectRead(
  read: () => Promise<string | null>,
  expected: string | RegExp,
) {
  let actual: string | null = null;
  try {
    await browser.waitUntil(async () => {
      actual = await read();
      return typeof expected === "string"
        ? actual === expected
        : actual !== null && expected.test(actual);
    });
  } catch (cause) {
    const wanted =
      typeof expected === "string" ? JSON.stringify(expected) : expected;
    throw new Error(`Expected ${wanted}, received ${JSON.stringify(actual)}`, {
      cause,
    });
  }
}

/** Use this instead of `toHaveText` for an element that is found by its state. */
export const expectText = (find: () => Target, expected: string | RegExp) =>
  expectRead(() => find().getText(), expected);

/** Use this instead of `toHaveAttribute` for an element that is found by its state. */
export const expectLabel = (find: () => Target, expected: string) =>
  expectRead(() => find().getAttribute("aria-label"), expected);
