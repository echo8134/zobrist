import { useEffect, useState } from "react";
import { MoveBoard, ReadOnlyBoard } from "../board/Board";
import { Answered, ExerciseBoard, PreviewBoard } from "../component";
import { Frame } from "../frame/Frame";
import styles from "./AppFrame.module.css";
import { type Answers, answerWhileSignedIn } from "./answers";
import type { Client } from "./api";
import { filesAnswers } from "./files/answers";
import { openGames } from "./games";
import { answered } from "./invoke";

const { problem: problemLine } = styles;

/** What the frame asks when it starts. The browser has no boards to bring back yet. */
const start: Answers = {
  RestoreBoards: ({ type }) => ({ type, boards: [], selected: null }),
  CheckpointBoards: ({ type }) => ({ type }),
  // The guided tour shows pages that the web app does not have.
  IsNewPlayer: ({ type }) => ({ type, new: false }),
};

/** The frame of the desktop app with the games that are open in this browser. */
export default function AppFrame({
  api,
  owner,
}: {
  api: Client;
  /** The ID of the account. */
  owner: string;
}) {
  const [ready, setReady] = useState(false);
  const [problem, setProblem] = useState("");
  useEffect(() => {
    let left = false;
    let leave = () => {};
    openGames(setProblem).then(
      (games) => {
        if (left) return;
        const stop = answerWhileSignedIn({
          ...start,
          ...games.answers,
          ...filesAnswers(api, owner),
        });
        leave = () => {
          stop();
          games.clear();
        };
        setReady(true);
      },
      () => setProblem("Zobrist could not start. Reload the page to go on."),
    );
    return () => {
      left = true;
      leave();
    };
  }, [api, owner]);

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
