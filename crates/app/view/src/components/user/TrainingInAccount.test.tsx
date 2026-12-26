import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { TrainingSaved } from "./TrainingInAccount";

const page = (training: { saving: boolean; bytes: number }, asking = false) =>
  renderToStaticMarkup(
    <TrainingSaved
      training={training}
      asking={asking}
      busy={false}
      problem=""
      onAsk={vi.fn()}
      onChange={vi.fn()}
    />,
  );

test("an account without results has nothing to delete", () => {
  const markup = page({ saving: true, bytes: 0 });
  expect(markup).toContain('checked=""');
  expect(markup).toContain("Save training results in this account");
  expect(markup).not.toContain("Delete");
});

test("saved results can be deleted also while saving is off, after a question", () => {
  const markup = page({ saving: false, bytes: 900 });
  expect(markup).toContain('aria-checked="false"');
  expect(markup).not.toContain('checked=""');
  expect(markup).toContain("Delete…</button>");
  const asking = page({ saving: false, bytes: 900 }, true);
  expect(asking).toContain("Delete results</button>");
  expect(asking).toContain("Cancel</button>");
});
