import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { Answered } from "../component";
import type { GamePicture } from "../generated/GamePicture";
import { GameDataForm } from "./GameDataForm";

const picture = { tags: [], result: "unknown" } as unknown as GamePicture;
const form = (
  <GameDataForm
    mode="openToSave"
    picture={picture}
    source={undefined}
    target={undefined}
    onSetTag={vi.fn()}
    onSetResult={vi.fn()}
    onSave={vi.fn()}
    onClose={vi.fn()}
  >
    {null}
  </GameDataForm>
);

function buttons(page: string) {
  return [...page.matchAll(/<button[^>]*>([^<]+)</g)].map((match) => match[1]);
}

test("the save form offers a PGN file only where one can be picked", () => {
  expect(buttons(renderToStaticMarkup(form))).toEqual([
    "Existing PGN…",
    "New PGN…",
    "Cancel",
    "Save",
  ]);
  const web = <Answered value={() => false}>{form}</Answered>;
  expect(buttons(renderToStaticMarkup(web))).toEqual(["Cancel", "Save"]);
});
