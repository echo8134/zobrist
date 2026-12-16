import { expect, test } from "vitest";
import type { EngineOption } from "../../generated/EngineOption";
import { engineOverrides, sliderMaximum } from "./EngineSettings";

const threads: EngineOption = {
  kind: "spin",
  name: "Threads",
  initial: "1",
  value: "1",
  min: 1,
  max: 1024,
  choices: [],
  managed: null,
};
const hash = {
  ...threads,
  name: "Hash",
  initial: "16",
  value: "16",
  max: 33_554_432,
};

test("the sliders keep common values in reach without limiting typed values", () => {
  expect(sliderMaximum(threads, 12)).toBe(12);
  expect(sliderMaximum({ ...threads, max: 4 }, 12)).toBe(4);
  expect(sliderMaximum(hash, 12)).toBe(1024);
  expect(sliderMaximum({ ...hash, max: 512 }, 12)).toBe(512);
  expect(sliderMaximum({ ...hash, min: 2048 }, 12)).toBeNull();
  expect(
    engineOverrides([
      { ...threads, value: "32" },
      { ...hash, value: "4096" },
    ]),
  ).toEqual({
    Threads: "32",
    Hash: "4096",
  });
});

test("an invalid number prevents saving the entire draft", () => {
  for (const value of ["", "0", "1.5", "1025"]) {
    expect(
      engineOverrides([
        { ...hash, value: "64" },
        { ...threads, value },
      ]),
    ).toBeUndefined();
  }
});

test("only editable overrides are saved under the engine's own option names", () => {
  const option = { ...threads, min: null, max: null };
  expect(
    engineOverrides([
      threads,
      { ...hash, value: "00016" },
      {
        ...threads,
        name: "MultiPV",
        managed: "Use the analysis pane.",
        value: "5",
      },
      {
        ...option,
        name: "Clear Hash",
        kind: "button",
        initial: "",
        value: "true",
      },
      {
        ...option,
        name: "Use book",
        kind: "check",
        initial: "true",
        value: "false",
      },
      {
        ...option,
        name: "Style",
        kind: "combo",
        choices: ["Quiet", "Active"],
        initial: "Quiet",
        value: "Active",
      },
      {
        ...option,
        name: "Book file",
        kind: "string",
        initial: "",
        value: "My lines.bin",
      },
    ]),
  ).toEqual({
    "Use book": "false",
    Style: "Active",
    "Book file": "My lines.bin",
  });
  expect(engineOverrides([threads, hash])).toEqual({});
});
