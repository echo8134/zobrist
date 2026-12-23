import { browser, expect } from "@wdio/globals";
import { chooseBoardTool, expectBoard, expectMove, rightClick } from "./board";
import { nativeClick, nativePointer } from "./native-pointer";
import { tile } from "./tiles";

describe("editing a note directly in the notation", () => {
  const notation = () => tile("Notation");
  const note = (text: string) => notation().$(`span=${text}`);
  const editor = () => notation().$("textarea");
  // The embedded driver sends two separate clicks without a dblclick event.
  const edit = async (text: string) => {
    await note(text).waitForDisplayed();
    await browser.execute(
      `const note = [...document.querySelectorAll('main:not([hidden]) section[aria-label="Notation"] ol span')].find(span => span.textContent === arguments[0]);
       note.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, detail: 2 }));`,
      text,
    );
  };

  it("edits either side of an unselected move without moving the board or losing a recorded value", async () => {
    await browser.switchToWindow("main");
    await browser.$("header").$("aria/New board").click();
    await chooseBoardTool("Edit", "Paste PGN…");
    await browser
      .$("aria/PGN text")
      .setValue(
        "1. e4 e5 ({Alternative} 1... c5 {Sicilian. [%eval -0.25]}) 2. Nf3 *",
      );
    await browser.$("aria/Open as new game").click();
    await notation().$("button=e5").click();
    await expectMove(browser, "e5");

    await note("Sicilian.").click();
    await expect(editor()).not.toExist();
    await edit("Alternative");
    await expect(editor()).toBeFocused();
    await expect(editor()).toHaveAttribute(
      "aria-label",
      "Comment before 1... c5",
    );
    await editor().setValue("Try this");
    await edit("Sicilian.");
    await expect(editor()).toHaveValue("Try this");
    await editor().click();
    await browser.keys("Enter");
    await expect(note("Try this")).toBeDisplayed();
    await expectMove(browser, "e5");

    await edit("Sicilian.");
    await expect(editor()).toHaveAttribute(
      "aria-label",
      "Comment after 1... c5",
    );
    await editor().setValue("Discard this");
    await browser.keys("Escape");
    await expect(note("Sicilian.")).toBeDisplayed();
    await expectMove(browser, "e5");
    await edit("Sicilian.");
    await editor().setValue("Fight for the centre.");
    await browser.keys("Enter");
    await expect(note("Fight for the centre.")).toBeDisplayed();
    await expectMove(browser, "e5");
    await browser.keys(["Control", "z"]);
    await expect(note("Sicilian.")).toBeDisplayed();
    await expect(note("Try this")).toBeDisplayed();
    await browser.keys(["Control", "y"]);
    await expect(note("Fight for the centre.")).toBeDisplayed();
    await notation().$("button=c5").click();
    await expect(
      notation().$('[aria-label="Recorded move values"] li'),
    ).toHaveText("Evaluation -0.25");
  });

  it("keeps a note on its original move across navigation without the notation tile", async () => {
    await browser.switchToWindow("main");
    await browser.$("header").$("aria/New board").click();
    await chooseBoardTool("Edit", "Paste PGN…");
    await browser.$("aria/PGN text").setValue("1. e4 {Plan} e5 2. Nf3 *");
    await browser.$("aria/Open as new game").click();
    await notation().$("button=e4").click();
    await expectMove(browser, "e4");
    await edit("Plan");
    await editor().setValue("Test the centre.");
    await browser.$("aria/Close Notation").click();
    // The animation drops the tile label before it unmounts the editor.
    await expect(
      browser.$('main textarea[aria-label="Comment after 1. e4"]'),
    ).not.toExist();
    await browser.$("aria/Next move").click();
    await chooseBoardTool("View", "Notation");
    await expectMove(browser, "e5");
    await expect(editor()).toHaveValue("Test the centre.");
    await expect(editor()).toHaveAttribute("aria-label", "Comment after 1. e4");
    await browser.$("aria/Save comment").click();
    await expect(note("Test the centre.")).toBeDisplayed();
    await expectMove(browser, "e5");
  });

  it("leaves the reader at the introduction after a variation edit until the next move", async () => {
    await browser.switchToWindow("main");
    await browser.$("header").$("aria/New board").click();
    await chooseBoardTool("Edit", "Paste PGN…");
    const lesson = "{Compare the plans.} ".repeat(60);
    await browser
      .$("aria/PGN text")
      .setValue(
        `{Chapter one} ${lesson}1. e4 e5 (1... c5 {Alternative}) 2. Nf3 *`,
      );
    await browser.$("aria/Open as new game").click();
    await notation().$("button=e5").scrollIntoView();
    await notation().$("button=e5").click();
    await expectMove(browser, "e5");

    await edit("Alternative");
    await expect(editor()).toBeFocused();
    await editor().setValue("Play for the centre.");
    await browser.keys("Enter");
    await expect(note("Play for the centre.")).toBeDisplayed();
    await expectMove(browser, "e5");
    await expectBoard([
      "rnbqkbnr",
      "pppp.ppp",
      "........",
      "....p...",
      "....P...",
      "........",
      "PPPP.PPP",
      "RNBQKBNR",
    ]);

    // Give the resize observer a frame to react before checking the reading position.
    expect(
      await browser.executeAsync(
        `const pane = arguments[0].querySelector("ol").parentElement;
         const note = arguments[1].getBoundingClientRect();
         const done = arguments[2];
         const bounds = pane.getBoundingClientRect();
         const visible = note.top >= bounds.top && note.bottom <= bounds.bottom;
         pane.scrollTop = 0;
         pane.style.maxHeight = (bounds.height - 40) + "px";
         requestAnimationFrame(() => requestAnimationFrame(() => {
           const resized = pane.getBoundingClientRect().height < bounds.height;
           const top = pane.scrollTop;
           pane.style.removeProperty("max-height");
           done({visible, resized, top});
         }));`,
        await notation().getElement(),
        await note("Play for the centre.").getElement(),
      ),
    ).toEqual({ visible: true, resized: true, top: 0 });

    await browser.keys("ArrowRight");
    await expectMove(browser, "Nf3");
    expect(
      await browser.execute(
        `const bounds = arguments[0].querySelector("ol").parentElement.getBoundingClientRect();
         const move = arguments[0].querySelector("button[aria-current]").getBoundingClientRect();
         return move.top >= bounds.top && move.bottom <= bounds.bottom;`,
        await notation().getElement(),
      ),
    ).toBe(true);
  });

  it("edits a chapter paragraph and a single note in a variation with its siblings still visible", async () => {
    await browser.switchToWindow("main");
    await browser.$("header").$("aria/New board").click();
    await chooseBoardTool("Edit", "Paste PGN…");
    await browser
      .$("aria/PGN text")
      .setValue(
        "{Chapter one} {[%csl Ge4]} {Plan} 1. e4 e5 (1... c5 {First} {[%eval -0.25]} {Second} {Third}) 2. Nf3 *",
      );
    // Dismiss the previous spec's Files tooltip before it can intercept the Nf3 click.
    nativePointer("move", "0", "0");
    await browser.$("aria/Open as new game").click();
    await nativeClick(browser, notation().$("button=Nf3"));
    await expectMove(browser, "Nf3");
    await edit("Plan");
    await expect(editor()).toHaveValue("Plan");
    await expect(editor()).toHaveAttribute(
      "aria-label",
      "Comment before 1. e4 (2 of 2)",
    );
    await expect(note("Chapter one")).toBeDisplayed();
    await editor().setValue("Study the centre.");
    await browser.keys("Enter");
    await expect(note("Study the centre.")).toBeDisplayed();
    await expectMove(browser, "Nf3");
    await rightClick(notation().$("button=c5"));
    await browser.$("aria/Edit comment after").click();
    await browser.$("aria/2. Second").click();
    await expect(editor()).toHaveValue("Second");
    await expect(note("First")).toBeDisplayed();
    await expect(note("Third")).toBeDisplayed();
    await editor().clearValue();
    await browser.keys("Enter");
    await expect(editor()).not.toExist();
    await expect(note("Second")).not.toExist();
    await expect(note("Third")).toBeDisplayed();
    await expectMove(browser, "Nf3");
    await browser.keys(["Control", "z"]);
    await expect(note("Second")).toBeDisplayed();
    await expect(note("Study the centre.")).toBeDisplayed();
    await expectMove(browser, "Nf3");
  });
});
