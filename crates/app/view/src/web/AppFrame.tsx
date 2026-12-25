import { useEffect, useState } from "react";
import { MoveBoard, ReadOnlyBoard } from "../board/Board";
import { Answered, ExerciseBoard, PreviewBoard } from "../component";
import { Frame } from "../frame/Frame";
import styles from "./AppFrame.module.css";
import { type Answers, answerWhileSignedIn } from "./answers";
import type { Client } from "./api";
import { hearRefusals, openBoards } from "./boards";
import { filesAnswers } from "./files/answers";
import { answered } from "./invoke";

const { problem: problemLine } = styles;

const start: Answers = {
  // The guided tour shows pages that the web app does not have.
  IsNewPlayer: ({ type }) => ({ type, new: false }),
};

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
  useEffect(() => {
    let left = false;
    let stop = () => {};
    async function begin() {
      const { games, keeper } = await openBoards();
      if (left) return;
      hearRefusals(setProblem);
      const answers = await keeper.signIn(api, account);
      if (left) return;
      stop = answerWhileSignedIn({
        ...start,
        ...games.answers,
        ...filesAnswers(api, account),
        ...answers,
      });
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
    <div className="desktop">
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
              <Frame />
            </ExerciseBoard>
          </PreviewBoard>
        </Answered>
      )}
    </div>
  );
}
