import { useEffect, useRef, useState } from "react";
import { MoveBoard, ReadOnlyBoard } from "../board/Board";
import { Answered, ExerciseBoard, PreviewBoard } from "../component";
import { Frame } from "../frame/Frame";
import { errorText } from "../ipc";
import { Phone } from "../phone/Phone";
import styles from "./AppFrame.module.css";
import "./phone.css";
import { type Answers, answerWhileSignedIn } from "./answers";
import type { Client, Draft } from "./api";
import { hearRefusals, openBoards } from "./boards";
import { finishComments } from "./drafts";
import { engineAnswers } from "./engineAnswers";
import { filesAnswers } from "./files/answers";
import type { Games } from "./games";
import { answered } from "./invoke";
import { usePhoneView } from "./phone";
import { puzzleAnswers } from "./puzzles";
import { takeSentGame } from "./sentGame";

const { problem: problemLine } = styles;

const start: Answers = {
  // The guided tour shows pages that the web app does not have.
  IsNewPlayer: ({ type }) => ({ type, new: false }),
};

/** Opens a game from a link next to the kept ones. Resolves to what the player should know. */
async function openSent({ pgn }: Draft) {
  const { games, keeper } = await openBoards();
  try {
    const { opened } = await games.answers.OpenPgnText({
      type: "OpenPgnText",
      text: pgn,
    });
    if (!opened) return "The link holds no game.";
    await keeper.select(opened.game);
    return opened.problem;
  } catch (error) {
    return `The game from the link could not be opened. ${errorText(error)}`;
  }
}

/** The frame of the desktop app with the games that are open in this browser. */
export default function AppFrame({
  api,
  account,
}: {
  api: Client;
  account: string;
}) {
  const [ready, setReady] = useState(false);
  const [problem, setProblem] = useState("");
  const open = useRef<Games>(undefined);
  const phone = usePhoneView(() => {
    if (open.current) finishComments(open.current);
  });
  useEffect(() => {
    let left = false;
    let stop = () => {};
    async function begin() {
      const { games, keeper } = await openBoards();
      if (left) return;
      open.current = games;
      hearRefusals(setProblem);
      const answers = await keeper.signIn(api, account);
      const rust = await import("./rust/zobrist_browser");
      if (left) return;
      const sent = takeSentGame();
      const refused = sent && (await openSent(sent));
      if (left) return;
      if (refused) setProblem(refused);
      const engine = engineAnswers(games);
      const puzzles = puzzleAnswers(api, account, rust, games);
      const leave = answerWhileSignedIn({
        ...start,
        ...games.answers,
        ...engine.answers,
        ...filesAnswers(api, account),
        ...answers,
        ...puzzles.answers,
      });
      stop = () => {
        leave();
        engine.stop();
        puzzles.leave();
      };
      setReady(true);
    }
    begin().catch(() =>
      setProblem("Zobrist could not start. Reload the page to go on."),
    );
    return () => {
      left = true;
      stop();
    };
  }, [api, account]);

  return (
    <div className="desktop appFrame">
      {problem && (
        <p className={problemLine} role="alert">
          {problem}{" "}
          <button type="button" onClick={() => setProblem("")}>
            Dismiss
          </button>
        </p>
      )}
      {ready && (
        <Answered value={answered}>
          <PreviewBoard value={ReadOnlyBoard}>
            <ExerciseBoard value={MoveBoard}>
              {phone ? <Phone inBrowser /> : <Frame />}
            </ExerciseBoard>
          </PreviewBoard>
        </Answered>
      )}
    </div>
  );
}
