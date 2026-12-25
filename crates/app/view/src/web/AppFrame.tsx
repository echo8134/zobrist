import { useEffect, useState } from "react";
import { MoveBoard, ReadOnlyBoard } from "../board/Board";
import { Answered, ExerciseBoard, PreviewBoard } from "../component";
import { Frame } from "../frame/Frame";
import styles from "./AppFrame.module.css";
import { type Answers, answerWhileSignedIn } from "./answers";
import type { Client } from "./api";
import { openGames } from "./games";
import { answered } from "./invoke";
import { puzzleAnswers } from "./puzzles";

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
  /** The account whose results wait in this browser. */
  owner: string;
}) {
  const [ready, setReady] = useState(false);
  const [problem, setProblem] = useState("");
  useEffect(() => {
    let left = false;
    let leave = () => {};
    Promise.all([openGames(setProblem), import("./rust/zobrist_browser")]).then(
      ([games, rust]) => {
        if (left) return;
        const puzzles = puzzleAnswers(api, owner, rust, games);
        const stop = answerWhileSignedIn({
          ...start,
          ...games.answers,
          ...puzzles.answers,
        });
        leave = () => {
          stop();
          puzzles.leave();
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
