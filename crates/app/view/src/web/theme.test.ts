import { afterEach, expect, test, vi } from "vitest";
import { startWebTheme } from "./theme";

function openBrowser(stored?: string) {
  const values = new Map(stored ? [["zobrist.theme", stored]] : []);
  const page = new Map<string, string>();
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    },
  });
  vi.stubGlobal("document", {
    documentElement: {
      setAttribute: (name: string, value: string) => page.set(name, value),
      removeAttribute: (name: string) => page.delete(name),
      style: { setProperty() {}, removeProperty() {} },
    },
  });
  return { values, page };
}

afterEach(() => vi.unstubAllGlobals());

test("a theme chosen in the earlier web app is still chosen on the next visit", () => {
  for (const [earlier, name] of [
    ["Light", "light"],
    ["Dark", "dark"],
  ] as const) {
    const { values, page } = openBrowser(earlier);
    startWebTheme();
    expect(page.get("data-theme")).toBe(name);
    expect(values).toEqual(new Map([["zobrist.theme", name]]));
  }
  const { page } = openBrowser("sepia");
  startWebTheme();
  expect(page.get("data-theme")).toBe("sepia");
});

test("a first visit and an unknown stored theme start in Dark", () => {
  for (const stored of [undefined, "System", "Neon"]) {
    const { page } = openBrowser(stored);
    startWebTheme();
    expect(page.get("data-theme")).toBe("dark");
  }
});

test("a browser without storage starts in Dark", () => {
  const { page } = openBrowser();
  vi.stubGlobal("window", {
    get localStorage() {
      throw new Error("denied");
    },
  });
  expect(() => startWebTheme()).not.toThrow();
  expect(page.get("data-theme")).toBe("dark");
});
