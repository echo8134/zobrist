import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { Phone } from "../phone/Phone";

vi.mock("../components/list", () => import("../components/webList"));
vi.mock("../ipc", () => ({
  ask: vi.fn(() => new Promise(() => {})),
  errorText: String,
}));

test("the phone view stands with the components of the web app alone", () => {
  expect(renderToStaticMarkup(<Phone saves />)).toContain("<main");
});
