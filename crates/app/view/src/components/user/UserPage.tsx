import { ChessKnight, ChevronDown, Globe, Monitor, User } from "lucide-react";
import {
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { AccountRevision } from "../../component";
import type { LichessAction } from "../../generated/LichessAction";
import type { LichessRow } from "../../generated/LichessRow";
import type { ZobristAction } from "../../generated/ZobristAction";
import type { ZobristRow } from "../../generated/ZobristRow";
import {
  ask,
  errorText,
  lichessTransferPending,
  subscribeLichessTransfer,
} from "../../ipc";
import styles from "./UserPage.module.css";

const {
  piece,
  name,
  identity,
  content,
  profile,
  profileIcon,
  title,
  secondary,
  accounts,
  list,
  provider,
  row,
  status,
  chevron,
  description,
  connection,
  methods,
  nameForm,
  actions,
  refusal,
} = styles;

// On returning to User, the first read must follow the player's last action.
const lichessAccount = {
  read: () => ask({ type: "LichessAccount", action: "State" }),
  change: (action: LichessAction) => ask({ type: "LichessAccount", action }),
  lastAction: Promise.resolve<unknown>(undefined),
};
const zobristAccount = {
  read: () => ask({ type: "ZobristAccount", action: "State" }),
  change: (action: ZobristAction) => ask({ type: "ZobristAccount", action }),
  lastAction: Promise.resolve<unknown>(undefined),
};
type ChessComRow = { state: "Empty" } | { state: "Saved"; name: string };
type ChessComAction =
  | { type: "SaveChessComSource"; name: string }
  | { type: "RemoveChessComSource"; name: string };
const chessComRow = ({ name }: { name: string | null }) => {
  const row: ChessComRow =
    name === null ? { state: "Empty" } : { state: "Saved", name };
  return { row };
};
const chessComSource = {
  read: () => ask({ type: "ChessComSource" }).then(chessComRow),
  change: (action: ChessComAction) => ask(action).then(chessComRow),
  lastAction: Promise.resolve<unknown>(undefined),
};

function useAccount<Action, Row extends LichessRow | ZobristRow | ChessComRow>(
  source: {
    read: () => Promise<{ row: Row }>;
    change: (action: Action) => Promise<{ row: Row }>;
    lastAction: Promise<unknown>;
  },
  active: boolean,
  notify: () => void,
) {
  const revision = useContext(AccountRevision);
  const [account, setAccount] = useState<Row>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const generation = useRef(0);

  useEffect(() => {
    if (!active) {
      setAccount(undefined);
      setError("");
      return;
    }
    if (busy) return;
    const current = ++generation.current;
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      try {
        await source.lastAction.catch(() => {});
        if (generation.current !== current) return;
        const { row } = await source.read();
        if (generation.current !== current) return;
        setAccount(row);
        if (
          row.state === "Waiting" ||
          row.state === "Finishing" ||
          row.state === "SigningOut"
        ) {
          timer = setTimeout(read, 150);
        } else if (row.state === "SignedIn") {
          timer = setTimeout(read, row.checkAfter * 1000);
        }
      } catch (reason) {
        if (generation.current === current) {
          setAccount(undefined);
          setError(errorText(reason));
        }
      }
    }
    void read();
    return () => {
      ++generation.current;
      clearTimeout(timer);
    };
  }, [active, busy, source, revision]);

  async function change(action: Action) {
    ++generation.current;
    setBusy(true);
    setError("");
    try {
      const result = source.change(action);
      source.lastAction = result;
      setAccount((await result).row);
    } catch (reason) {
      setAccount(undefined);
      setError(errorText(reason));
    } finally {
      setBusy(false);
      notify();
    }
  }

  return { account, busy, error, change };
}

function ZobristProfile({ active, onAccountChange }: AccountProps) {
  const { account, busy, error, change } = useAccount(
    zobristAccount,
    active,
    onAccountChange,
  );
  const google = useId();
  const others = useId();
  const signedOut = account
    ? account.state === "SignedOut" || account.state === "Disabled"
    : error !== "";
  const message = error || (account?.state === "SignedOut" && account.message);
  return (
    <section aria-labelledby="zobrist-account" className={accounts}>
      <h2 className={title} id="zobrist-account">
        Zobrist account
      </h2>
      <div className={list}>
        <div className={provider}>
          <div className={row}>
            <span className={piece}>
              <User aria-hidden="true" />
            </span>
            <span className={identity} role="status">
              {account?.state === "SignedIn" ? (
                <>
                  Signed in as <bdi>{account.name}</bdi>
                </>
              ) : account?.state === "Waiting" ? (
                "Waiting for Google in your browser"
              ) : account?.state === "Finishing" ? (
                "Finishing sign-in…"
              ) : account?.state === "SigningOut" ? (
                "Signed out here. Waiting for WorkOS…"
              ) : (
                account && "Signed out"
              )}
            </span>
            <div className={connection}>
              {account?.state === "Waiting" ||
              account?.state === "SigningOut" ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void change("Cancel")}
                >
                  {account.state === "Waiting" ? "Cancel" : "Stop waiting"}
                </button>
              ) : account?.state === "SignedIn" ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void change("SignOut")}
                >
                  Sign out
                </button>
              ) : null}
            </div>
          </div>
          {signedOut && (
            <fieldset
              className={methods}
              aria-label="Sign in or create an account"
            >
              <button
                type="button"
                disabled={busy || account?.state !== "SignedOut"}
                aria-describedby={google}
                onClick={() => void change("SignIn")}
              >
                Continue with Google
              </button>
              <button type="button" disabled aria-describedby={others}>
                Continue with Apple
              </button>
              <button type="button" disabled aria-describedby={others}>
                Continue with email
              </button>
            </fieldset>
          )}
          <p className={description}>
            {signedOut && (
              <>
                <span id={google}>
                  {account?.state === "Disabled"
                    ? "Google is unavailable because sign-in is not set up in this copy of Zobrist."
                    : "Continue with Google to sign in or create an account."}
                </span>{" "}
                <span id={others}>Apple and email are unavailable.</span>{" "}
              </>
            )}
            Closed beta access is granted separately.
          </p>
          {message && (
            <p role="alert" className={refusal}>
              {message}
            </p>
          )}
        </div>
      </div>
    </section>
  );
}

type AccountProps = { active: boolean; onAccountChange: () => void };

function UsernameForm({
  disabled,
  problem,
  save,
}: {
  disabled: boolean;
  problem: string | undefined;
  save: (name: string) => void;
}) {
  const [username, setUsername] = useState("");
  const name = username.trim();
  return (
    <form
      className={nameForm}
      aria-label="Chess.com username"
      onSubmit={(event) => {
        event.preventDefault();
        if (name && !disabled) save(name);
      }}
    >
      <label>
        Public username
        <input
          type="text"
          required
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          value={username}
          readOnly={disabled}
          aria-invalid={!!problem}
          aria-describedby={problem}
          onChange={(event) => setUsername(event.target.value)}
        />
      </label>
      <button type="submit" disabled={disabled || !name}>
        Save username
      </button>
    </form>
  );
}

function ChessComSource({ active, onAccountChange }: AccountProps) {
  const { account, busy, error, change } = useAccount(
    chessComSource,
    active,
    onAccountChange,
  );
  const problem = useId();
  const saved = account?.state === "Saved" ? account.name : undefined;
  return (
    <div className={provider}>
      <div className={row}>
        <span className={piece}>
          <Globe aria-hidden="true" />
        </span>
        <span className={name}>Chess.com</span>
        <div className={connection}>
          <span className={status} role="status">
            {saved ? (
              <>
                Public username <bdi>{saved}</bdi>, not verified
              </>
            ) : (
              account && "No username saved"
            )}
          </span>
          {saved && (
            <button
              type="button"
              disabled={busy}
              aria-label="Remove Chess.com username"
              onClick={() =>
                void change({ type: "RemoveChessComSource", name: saved })
              }
            >
              Remove
            </button>
          )}
        </div>
      </div>
      {/* A refused name stays in the field while the saved name is read again. */}
      {!saved && (account || error) && (
        <UsernameForm
          disabled={busy || !account}
          problem={error ? problem : undefined}
          save={(name) => void change({ type: "SaveChessComSource", name })}
        />
      )}
      {error && (
        <p role="alert" className={refusal} id={problem}>
          {error}
        </p>
      )}
      <p className={description}>
        {saved
          ? "Import games in My games. Removing the username keeps the games you already imported."
          : "Saving does not verify the username or fetch games. Import games in My games."}{" "}
        Zobrist is not affiliated with Chess.com.
      </p>
    </div>
  );
}

export function UserPage({ active, onAccountChange }: AccountProps) {
  const { account, busy, error, change } = useAccount(
    lichessAccount,
    active,
    onAccountChange,
  );
  const transferring = useSyncExternalStore(
    subscribeLichessTransfer,
    lichessTransferPending,
    lichessTransferPending,
  );
  const lichess = (
    <>
      <span className={piece}>
        <ChessKnight aria-hidden="true" />
      </span>
      <span className={name}>Lichess</span>
    </>
  );
  const message = error || (account?.state === "Refused" && account.message);
  return (
    <div className={content}>
      <div className={profile}>
        <span className={profileIcon}>
          <Monitor aria-hidden="true" />
        </span>
        <div>
          <h2 className={title}>Local profile</h2>
          <p className={secondary}>On this device</p>
        </div>
      </div>
      <ZobristProfile active={active} onAccountChange={onAccountChange} />
      <section aria-labelledby="chess-accounts" className={accounts}>
        <h2 className={title} id="chess-accounts">
          Connected accounts
        </h2>
        <div className={list}>
          <div className={provider}>
            {account?.state === "Connected" ? (
              <details>
                <summary className={row}>
                  {lichess}
                  <span className={status}>Connected as {account.name}</span>
                  <ChevronDown aria-hidden="true" className={chevron} />
                </summary>
                <p className={description}>
                  In My games, import your public games or download them as a
                  PGN. In Files, open My Lichess Studies to import a study.
                </p>
                <div className={actions}>
                  <button
                    type="button"
                    disabled={busy || transferring}
                    onClick={() => void change("Disconnect")}
                  >
                    Disconnect
                  </button>
                </div>
              </details>
            ) : (
              <div className={row}>
                {lichess}
                <div className={connection}>
                  {account?.state === "Waiting" ? (
                    <>
                      <span>Waiting for Lichess in your browser</span>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void change("Cancel")}
                      >
                        Cancel
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      disabled={busy || !account}
                      onClick={() => void change("Connect")}
                    >
                      Connect
                    </button>
                  )}
                </div>
              </div>
            )}
            {account && account.state !== "Connected" && (
              <p className={description}>
                Connecting lets Zobrist read your public and private studies.
                Import them in Files and your public games in My games.
              </p>
            )}
            {message && (
              <p role="alert" className={refusal}>
                {message}
              </p>
            )}
          </div>
          <ChessComSource active={active} onAccountChange={onAccountChange} />
        </div>
      </section>
    </div>
  );
}
