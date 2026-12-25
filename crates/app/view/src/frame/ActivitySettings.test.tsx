import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import type { ActivityAnswer } from "../controls/activityEvents";
import { ActivitySettings } from "./ActivitySettings";

function settings(answer: ActivityAnswer | null) {
  const page = renderToStaticMarkup(
    <ActivitySettings answer={answer} change={vi.fn()} forget={vi.fn()} />,
  );
  expect(page).toContain("Please agree only if you are 16 or older.");
  return {
    switches: [...page.matchAll(/<input[^>]*>/g)].map(([input]) => ({
      on: input.includes("checked"),
      works: !input.includes("disabled"),
    })),
    deletes: page.includes(">Delete what was recorded</button>"),
  };
}

test("the settings show the answer, and the topics only work under a yes", () => {
  const off = {
    switches: [
      { on: false, works: true },
      { on: false, works: false },
    ],
    deletes: false,
  };
  expect(settings(null)).toEqual(off);
  expect(settings({ log: "no", text: 1 })).toEqual(off);
  expect(settings({ log: "yes", topics: false, text: 1 })).toEqual({
    switches: [
      { on: true, works: true },
      { on: false, works: true },
    ],
    deletes: true,
  });
  expect(settings({ log: "yes", topics: true, text: 1 })).toEqual({
    switches: [
      { on: true, works: true },
      { on: true, works: true },
    ],
    deletes: true,
  });
});
