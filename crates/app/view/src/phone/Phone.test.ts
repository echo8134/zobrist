import { expect, test, vi } from "vitest";
import { components } from "../components/list";
import { phoneFaces } from "./Phone";

vi.mock("../ipc", () => ({
  ask: vi.fn(() => new Promise(() => {})),
  errorText: String,
}));

// A new face of the desktop reaches the phone only on purpose.
test("a phone shows the engine and the notation of the desktop", () => {
  expect(phoneFaces).toEqual(["Engines", "Notation"]);
  const faces = components.flatMap((component) =>
    "beside" in component ? [component.name as string] : [],
  );
  expect(faces).toEqual(expect.arrayContaining([...phoneFaces]));
});
