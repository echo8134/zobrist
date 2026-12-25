import { expect, test, vi } from "vitest";
import { answerWhileSignedIn } from "./answers";
import { invoke } from "./invoke";

const undo = { type: "Undo", game: 3 } as const;
const ask = () => invoke("answer", { request: undo });

test("a signed-in player gets the answers of the session, and nobody gets them after it", async () => {
  await expect(ask()).rejects.toThrow("The web app cannot answer Undo.");
  const first = vi.fn(() => ({ type: "Undo", picture: null }) as const);
  const signOut = answerWhileSignedIn({ Undo: first });
  expect(await ask()).toEqual({ type: "Undo", picture: null });
  expect(first).toHaveBeenCalledExactlyOnceWith({ type: "Undo", game: 3 });
  signOut();
  await expect(ask()).rejects.toThrow("The web app cannot answer Undo.");
});

test("the end of an older session leaves the answers of the newer one", async () => {
  const signOutOld = answerWhileSignedIn({});
  const signOut = answerWhileSignedIn({
    Undo: async () => ({ type: "Undo", picture: null }),
  });
  signOutOld();
  expect(await ask()).toEqual({ type: "Undo", picture: null });
  signOut();
});
