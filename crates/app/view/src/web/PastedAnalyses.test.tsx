import { Children, isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, test, vi } from "vitest";
import { type Change, type PastedText, pastedText } from "../board/tabs";
import { PastedAnalyses } from "./PastedAnalyses";

const savePasted = vi.hoisted(() => vi.fn());
vi.mock("./boards", () => ({ keeperOfBoards: () => ({ savePasted }) }));
beforeEach(() => savePasted.mockReset());

/** Draws the line again after every change, as the board does. */
function open(further: number) {
  let pasted: PastedText | undefined = pastedText("the text", further);
  const drawn: Change[] = [];
  const tell = vi.fn();
  const change = (next: Change) => {
    if (next.type === "setPasted") pasted = next.pasted;
    else drawn.push(next);
  };
  const draw = () =>
    pasted &&
    PastedAnalyses({
      tab: { game: 7 },
      pasted,
      savesDatabases: false,
      change,
      app: { tell },
    });
  return {
    drawn,
    tell,
    words: () =>
      renderToStaticMarkup(draw())
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim(),
    click: (name: string) => button(draw(), name)?.(),
  };
}

function button(node: ReactNode, name: string): (() => void) | undefined {
  for (const child of Children.toArray(node)) {
    if (
      !isValidElement<{
        name?: string;
        children?: ReactNode;
        onClick?: () => void;
      }>(child)
    )
      continue;
    const { props } = child;
    if (props.onClick && (props.name ?? props.children) === name)
      return props.onClick;
    const inside = button(props.children, name);
    if (inside) return inside;
  }
  return undefined;
}

test("the line saves all games, tells where a refusal stopped it and goes on from there", async () => {
  const line = open(4);
  expect(line.words()).toBe(
    "The pasted text holds 4 more games. Save all 5 to My analyses",
  );
  const picture = { unsaved: false };
  savePasted.mockImplementationOnce(async (_game, _text, _from, _stop, say) => {
    say({ saved: 1, path: "/a/A.pgn", picture });
    say({ saved: 2, path: "/b/B.pgn" });
    expect(line.words()).toBe("2 of 5 games are saved in My analyses. Stop");
    return { refused: "C was not saved. Your storage is full.", problem: null };
  });
  line.click("Save all 5 to My analyses");
  await vi.waitFor(() =>
    expect(line.words()).toBe(
      "2 of 5 games are saved in My analyses. C was not saved. Your storage is full. Save the other 3",
    ),
  );
  expect(line.drawn).toEqual([{ type: "drawPicture", game: 7, picture }]);
  expect(line.tell).toHaveBeenCalledWith("gamesWritten", { path: "/b/B.pgn" });

  savePasted.mockImplementationOnce(async (game, text, from, _stop, say) => {
    expect([game, text, from]).toEqual([7, "the text", 2]);
    say({ saved: 5, path: "/e/E.pgn" });
    return { problem: "Game 4 (D - E): illegal move, 1 move kept" };
  });
  line.click("Save the other 3");
  await vi.waitFor(() =>
    expect(line.words()).toBe(
      "Saved 5 games in My analyses. Game 4 (D - E): illegal move, 1 move kept.",
    ),
  );
  line.click("Close message");
  expect(line.words()).toBe("");
});

test("the player can stop, and what is saved stays", async () => {
  const line = open(1);
  savePasted.mockImplementationOnce(async (_game, _text, _from, stop, say) => {
    say({ saved: 1, path: "/a/A.pgn" });
    await new Promise((resolve) => stop.addEventListener("abort", resolve));
    return { problem: null };
  });
  line.click("Save both to My analyses");
  line.click("Stop");
  await vi.waitFor(() =>
    expect(line.words()).toBe(
      "1 of 2 games are saved in My analyses. Save the other game",
    ),
  );
});

test("more than 100 games are counted but not saved", () => {
  expect(open(99).words()).toContain("Save all 100 to My analyses");
  expect(open(1200).words()).toBe(
    "The pasted text holds 1,200 more games. The website saves up to 100 pasted games at once.",
  );
});
