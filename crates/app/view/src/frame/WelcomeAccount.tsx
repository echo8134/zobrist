import { useId } from "react";
import { welcome } from "./tourSteps";
import styles from "./WelcomeAccount.module.css";

const { welcome: welcomeClass, without } = styles;

type Props = {
  onSignIn: () => void;
  onContinue: () => void;
  /** Runs when the player leaves the welcome altogether. */
  onLeave: () => void;
};

/** Asks a new player for an account before the tour. Nothing in the app depends on the answer. */
export function WelcomeAccount({ onSignIn, onContinue, onLeave }: Props) {
  const title = useId();
  return (
    <dialog
      className={welcomeClass}
      data-block-file-drop=""
      aria-labelledby={title}
      ref={(dialog) => {
        if (dialog && !dialog.open) dialog.showModal();
      }}
      onKeyDown={(event) => event.stopPropagation()}
      onClose={onLeave}
    >
      <h2 id={title}>{welcome.title}</h2>
      <p>{welcome.text}</p>
      <p>
        With an account you can also search the Cloud databases. A new account
        may have to be approved first.
      </p>
      <button
        type="button"
        className="actionButton mainButton"
        onClick={onSignIn}
      >
        Sign in
      </button>
      <button type="button" className={without} onClick={onContinue}>
        Continue without an account
      </button>
    </dialog>
  );
}
