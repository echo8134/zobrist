import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { CitedGames, CommentText } from "./CitedGames";

test("every citation of a kept game is a link and the rest of the comment is text", () => {
  const games = [
    { citation: "Ada – Ben, Match 1990 (1), 1-0", number: 1 },
    { citation: "Ada – Ben, Match 1990", number: 2 },
    { citation: "Cora – Dan", number: 3 },
  ];
  const drawn = (text: string) =>
    renderToStaticMarkup(
      <CitedGames value={{ games, open: async () => {} }}>
        <CommentText text={text} />
      </CitedGames>,
    )
      .replace(/<button[^>]*>/g, "[")
      .replaceAll("</button>", "]");
  expect(
    drawn("Compare Ada – Ben, Match 1990 (1), 1-0 with Cora – Dan here."),
  ).toBe("Compare [Ada – Ben, Match 1990 (1), 1-0] with [Cora – Dan] here.");
  expect(drawn("Ada – Ben, Match 1990 (2)")).toBe(
    "[Ada – Ben, Match 1990] (2)",
  );
  expect(drawn("Solid")).toBe("Solid");
});
