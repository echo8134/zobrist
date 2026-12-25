import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { expect, test } from "vitest";
import {
  colour,
  contrast,
  declarations,
  designValues,
  palettes,
  readable,
  themeValues,
  windowColours,
} from "./theme-colours";

test("every theme recolours the whole window but the board and keeps text, selection and focus readable", () => {
  expect([...themeValues.keys()]).toEqual([
    "dark",
    "light",
    "midnight",
    "sepia",
  ]);
  // Dark is the design itself. Its block only lets a preview show Dark inside another theme.
  expect(themeValues.get("dark")).toEqual(
    new Map(
      [
        "--text-color",
        "--background-color",
        "--analysis-accent",
        "--top-bar-background-color",
      ].map((name) => [name, designValues.get(name)]),
    ),
  );
  expect(windowColours).toContain("--tile-ground-color");
  expect(windowColours).not.toContain("--board-azure-dark");
  for (const theme of ["light", "midnight", "sepia"])
    expect([...(themeValues.get(theme)?.keys() ?? [])].sort()).toEqual(
      windowColours,
    );

  expect(
    ["dark", "light", "midnight", "sepia"].flatMap((theme) =>
      readable
        .filter(
          ([foreground, background, least]) =>
            contrast(colour(theme, foreground), colour(theme, background)) <
            least,
        )
        .map(
          ([foreground, background]) =>
            `${theme}: ${foreground} on ${background}`,
        ),
    ),
  ).toEqual([]);
});

test("derives every other window colour of a custom theme from its background, text and accent", () => {
  const custom = declarations(
    palettes.match(/\[data-custom-theme\] \{([^}]*)\}/)?.[1] ?? "",
  );
  const own = [
    "color-scheme",
    "--popover-shadow",
    "--background-color",
    "--text-color",
    "--analysis-accent",
  ];
  expect([...custom.keys()].sort()).toEqual(
    windowColours.filter((name) => !own.includes(name)),
  );
  for (const value of custom.values())
    expect(value).toMatch(
      /^(var\(--[\w-]+\)|color-mix\(\s*in srgb,\s*(var\(--[\w-]+\)|#[0-9a-f]{6}) \d+%,\s*var\(--[\w-]+\)\s*\))$/,
    );
});

for (const set of [
  {
    name: "merida",
    credit: "Merida chess pieces by Armando Hernandez Marroquin",
    license: "GPL-2.0-or-later",
    heading: "GNU GENERAL PUBLIC LICENSE",
    licenseDigest:
      "00d857bed08903a4f02325061f98ded6340800f1a18706e0473f656ecb884bbe",
  },
  {
    name: "firi",
    credit: "Firi chess pieces by James Faure",
    license: "CC-BY-4.0",
    heading: "Attribution 4.0 International",
    licenseDigest:
      "1f5a529dc95849305307f0d6861169d8cae9e99807e4abcec68ef9ad19235652",
  },
  {
    name: "mpchess",
    credit: "MPChess chess pieces by Maxime Chupin",
    license: "GPL-3.0-or-later",
    heading: "GNU GENERAL PUBLIC LICENSE",
    licenseDigest:
      "972a178adadacfbdddec346b16d45fd4ed9937ec5e4a5bb46d8685ba4e73a0b1",
  },
  {
    name: "cburnett",
    credit: "Cburnett chess pieces by Colin M.L. Burnett",
    license: "BSD-3-Clause",
    heading: "Redistribution and use in source and binary forms",
    licenseDigest:
      "663915d2d02e6fde5cb044045f6faa926e74f05ab87ae1c1cdac3378206bc7f8",
  },
  {
    name: "chessnut",
    credit: "Chessnut chess pieces by Alexis Luengas",
    license: "Apache-2.0",
    heading: "Apache License",
    licenseDigest:
      "0ffddef9e48f8a09aed5caf2d44f7ba1c1be2d9b8e0a6f693b1635b2d5566645",
  },
  {
    name: "studio",
    credit: "Studio chess pieces for zobrist",
    license: "GPL-3.0-or-later",
    heading: "GNU GENERAL PUBLIC LICENSE",
    licenseDigest:
      "972a178adadacfbdddec346b16d45fd4ed9937ec5e4a5bb46d8685ba4e73a0b1",
  },
]) {
  test(`bundles every ${set.name} piece, its credit and the full ${set.license} text`, () => {
    const folder = new URL(`../dist/pieces/${set.name}/`, import.meta.url);
    const images = readdirSync(folder, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith(".svg"))
      .map((entry) => entry.name)
      .sort();
    expect(images).toEqual([
      "bB.svg",
      "bK.svg",
      "bN.svg",
      "bP.svg",
      "bQ.svg",
      "bR.svg",
      "wB.svg",
      "wK.svg",
      "wN.svg",
      "wP.svg",
      "wQ.svg",
      "wR.svg",
    ]);
    const license = readFileSync(new URL("LICENSE.txt", folder), "utf8");
    expect(license.split(/\r?\n/).slice(0, 2)).toEqual([
      set.credit,
      set.license,
    ]);
    // Pin the published license text independently of line wrapping and the source links above it.
    const words = license.trim().replace(/\s+/g, " ");
    const start = words.indexOf(set.heading);
    expect(start).toBeGreaterThan(0);
    expect(createHash("sha256").update(words.slice(start)).digest("hex")).toBe(
      set.licenseDigest,
    );
  });
}
