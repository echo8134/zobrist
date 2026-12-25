import { afterEach, expect, test, vi } from "vitest";
import { savedTheme, saveTheme } from "./theme";

function openBrowser(stored?: string) {
  const values = new Map(stored ? [["zobrist.theme", stored]] : []);
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    },
  });
  return values;
}

afterEach(() => vi.unstubAllGlobals());

test("the chosen theme is still chosen on the next visit", () => {
  const values = openBrowser();
  expect(savedTheme()).toBe("System");
  saveTheme("Light");
  expect(savedTheme()).toBe("Light");
  saveTheme("Dark");
  expect(savedTheme()).toBe("Dark");
  saveTheme("System");
  expect(savedTheme()).toBe("System");
  expect(values.size).toBe(0);
});

test("an unknown stored theme follows the system", () => {
  openBrowser("Sepia");
  expect(savedTheme()).toBe("System");
});

test("a browser without storage follows the system and still takes a choice", () => {
  vi.stubGlobal("window", {
    get localStorage() {
      throw new Error("denied");
    },
  });
  expect(savedTheme()).toBe("System");
  expect(() => saveTheme("Dark")).not.toThrow();
});
