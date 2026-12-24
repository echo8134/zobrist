import { readFileSync } from "node:fs";

export function declarations(block: string) {
  return new Map(
    [...block.matchAll(/(--[\w-]+|color-scheme):\s*([^;]+);/g)].map(
      ([, name = "", value = ""]) => [name, value.trim()],
    ),
  );
}

const stylesheet = (name: string) =>
  readFileSync(new URL(`../src/${name}`, import.meta.url), "utf8");
const design = stylesheet("design.css");
export const palettes = stylesheet("themes.css");
export const designValues = declarations(
  design.match(/:root \{([^}]*)\}/)?.[1] ?? "",
);
export const themeValues = new Map(
  [...palettes.matchAll(/\[data-theme="(\w+)"\] \{([^}]*)\}/g)].map(
    ([, theme = "", block = ""]) => [theme, declarations(block)],
  ),
);

export function colour(theme: string, name: string): string {
  const value = themeValues.get(theme)?.get(name) ?? designValues.get(name);
  if (!value) throw new Error(`${name} has no value in ${theme}`);
  const reference = value.match(/^var\((--[\w-]+)\)$/)?.[1];
  return reference ? colour(theme, reference) : value;
}

export function contrast(foreground: string, background: string) {
  const luminance = (hex: string) => {
    const [red = 0, green = 0, blue = 0] = (hex.match(/[0-9a-f]{2}/gi) ?? [])
      .map((channel) => Number.parseInt(channel, 16) / 255)
      .map((channel) =>
        channel <= 0.04045
          ? channel / 12.92
          : ((channel + 0.055) / 1.055) ** 2.4,
      );
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  };
  const [lighter, darker] = [luminance(foreground), luminance(background)].sort(
    (first, second) => second - first,
  );
  return ((lighter ?? 0) + 0.05) / ((darker ?? 0) + 0.05);
}

export const windowColours = [...designValues]
  .filter(
    ([name, value]) =>
      /#[0-9a-f]{3,8}\b|rgb\(|^dark$/i.test(value) &&
      !/^--(board|player|promotion-chooser)-/.test(name),
  )
  .map(([name]) => name)
  .sort();

export const readable = [
  ["--text-color", "--background-color", 7],
  ["--text-color", "--top-bar-background-color", 7],
  ["--analysis-muted", "--background-color", 4.5],
  ["--analysis-muted", "--top-bar-background-color", 4.5],
  ["--analysis-accent", "--background-color", 4.5],
  ["--analysis-accent", "--analysis-tint", 4.5],
  ["--current-entry-color", "--current-entry-background-color", 4.5],
  ["--entry-color", "--background-color", 4.5],
  ["--entry-color", "--top-bar-background-color", 4.5],
  ["--tab-color", "--top-bar-background-color", 4.5],
  ["--current-tab-color", "--current-tab-background-color", 4.5],
  ["--close-button-color", "--current-tab-background-color", 4.5],
  ["--icon-button-color", "--top-bar-background-color", 4.5],
  ["--button-color", "--button-background-color", 4.5],
  ["--current-move-color", "--current-move-background-color", 4.5],
  ["--move-number-color", "--background-color", 4.5],
  ["--variation-color", "--background-color", 4.5],
  ["--comment-color", "--background-color", 4.5],
  ["--refusal-color", "--background-color", 4.5],
  ["--tile-close-color", "--background-color", 4.5],
  ["--dim-icon-button-color", "--background-color", 2],
] as const;
