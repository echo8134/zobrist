import { useState } from "react";
import styles from "../frame/Frame.module.css";
import { ApiError, type Client, message, type User } from "./api";
import { forgetGames } from "./boards";
import pageStyles from "./pages.module.css";
import { forgetResults } from "./training";

const { closeQuestion, closeAnswers } = styles;
const { answers } = pageStyles;

const deletedKey = "zobrist.accountDeleted";

/** Whether the account of this tab was just deleted. Tells it once, for the sign-in page. */
export function takeDeleted() {
  try {
    const deleted = window.sessionStorage.getItem(deletedKey) !== null;
    window.sessionStorage.removeItem(deletedKey);
    return deleted;
  } catch {
    return false;
  }
}

/**
 * Deletes the account on the server, then all that the browser keeps for it, and leaves the page.
 * Nothing in the browser goes before the server has confirmed.
 */
export async function deleteAccount(
  api: Client,
  account: string,
  forget: () => void,
) {
  const { signOut } = await api.deleteAccount();
  forget();
  forgetResults(account);
  await forgetGames().catch(() => {});
  try {
    window.sessionStorage.setItem(deletedKey, "");
  } catch {
    // The sign-in page then shows without the message.
  }
  api.notifySignOut();
  // Ends the session at the sign-in service too, or the next person here could sign in with it.
  window.location.assign(signOut ?? "/");
}

/** The server deletes no administrator and no account with an access code. */
export function mayDelete({ nonce }: Client, { administrator }: User) {
  return !!nonce && !administrator;
}

/**
 * Lets the player delete their account. The question stands beside the frame, so that nothing in
 * the frame can close it halfway.
 */
export function useAccountDeletion({
  api,
  user,
  signInAgain,
  forget,
}: {
  api: Client;
  user: User;
  /** Signs the player out, because the server begins no sign-in while a session is open. */
  signInAgain: () => void;
  /** Drops what the page itself keeps for the account. */
  forget: () => void;
}) {
  const [asked, setAsked] = useState(false);
  return {
    askToDelete: mayDelete(api, user) ? () => setAsked(true) : undefined,
    question: asked && (
      <DeleteAccountQuestion
        run={() => deleteAccount(api, user.id, forget)}
        signInAgain={() => {
          setAsked(false);
          signInAgain();
        }}
        stay={() => setAsked(false)}
      />
    ),
  };
}

export function DeleteAccountQuestion({
  run,
  signInAgain,
  stay,
}: {
  run: () => Promise<void>;
  signInAgain: () => void;
  stay: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  /** The server deletes an account only shortly after a sign-in. */
  const [old, setOld] = useState(false);
  async function confirm() {
    setBusy(true);
    setProblem("");
    try {
      // The page goes with it, so the answers stay off.
      await run();
    } catch (error) {
      setProblem(message(error));
      setOld(error instanceof ApiError && error.signInAgain);
      setBusy(false);
    }
  }
  return (
    <dialog
      className={closeQuestion}
      aria-labelledby="delete-account-message"
      aria-describedby="delete-account-reason"
      data-block-file-drop=""
      ref={(dialog) => {
        if (dialog && !dialog.open) dialog.showModal();
      }}
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) stay();
      }}
    >
      <h2 id="delete-account-message">Delete your account?</h2>
      <p id="delete-account-reason">
        This deletes your saved games, your feedback, your name and your email
        address from Zobrist, and your open games and puzzle results from this
        browser. It cannot be undone.
      </p>
      {problem && <p role="alert">{problem}</p>}
      <div className={`${closeAnswers} ${answers}`}>
        <button
          type="button"
          className="actionButton"
          disabled={busy}
          onClick={stay}
        >
          Cancel
        </button>
        {old ? (
          <button type="button" className="actionButton" onClick={signInAgain}>
            Sign in again
          </button>
        ) : (
          <button
            type="button"
            className="actionButton"
            disabled={busy}
            onClick={() => void confirm()}
          >
            {busy ? "Deleting…" : "Delete account"}
          </button>
        )}
      </div>
    </dialog>
  );
}
