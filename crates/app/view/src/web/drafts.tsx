import { type ComponentProps, use } from "react";
import { BoardIdentity, type Component } from "../component";

type Beside = NonNullable<Component["beside"]>;

/** The notation keeps an unfinished comment under the identity of the board, also out of view. */
const boards = new Map<number, WeakRef<object>>();
let hasDraft: Beside["hasDraft"];

/** Remembers which board shows which game, so that a sign-out finds the unfinished comments. */
export function watchDrafts<Face extends { beside: Beside }>(face: Face): Face {
  const { view: View } = face.beside;
  hasDraft = face.beside.hasDraft;
  function Watched(props: ComponentProps<Beside["view"]>) {
    boards.set(props.game.id, new WeakRef(use(BoardIdentity)));
    return <View {...props} />;
  }
  return { ...face, beside: { ...face.beside, view: Watched } };
}

/** Whether one of these open games has a comment that the player has not finished. */
export function hasUnfinishedComment(games: readonly number[]) {
  return games.some((game) => {
    const board = boards.get(game)?.deref();
    return !!board && !!hasDraft?.(board, true);
  });
}
