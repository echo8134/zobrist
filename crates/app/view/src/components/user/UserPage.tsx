import {
  ChessKnight,
  ChevronDown,
  Construction,
  Monitor,
  User,
} from "lucide-react";
import { useContext, useEffect, useRef, useState } from "react";
import { AccountRevision } from "../../component";
import type { LichessAction } from "../../generated/LichessAction";
import type { LichessRow } from "../../generated/LichessRow";
import type { ZobristAction } from "../../generated/ZobristAction";
import type { ZobristRow } from "../../generated/ZobristRow";
import { ask, errorText } from "../../ipc";
import { LichessDownload } from "./LichessDownload";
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

function useAccount<Action, Row extends LichessRow | ZobristRow>(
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
  if (!error && (!account || account.state === "Disabled")) return null;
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
                "Signed out"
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
              ) : account?.state === "SignedOut" ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void change("SignIn")}
                >
                  Sign in with Google
                </button>
              ) : null}
            </div>
          </div>
          <p className={description}>
            Your files stay on this device. Sign-in is optional.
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

export function UserPage({
  active,
  onAccountChange,
  onGamesWritten,
}: AccountProps & {
  onGamesWritten: (path: string) => void;
}) {
  const { account, busy, error, change } = useAccount(
    lichessAccount,
    active,
    onAccountChange,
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
                  Download public games. Dates are in UTC. Overlapping downloads
                  can add the same game twice. In Files, open My Lichess Studies
                  to import a study.
                </p>
                <LichessDownload
                  name={account.name}
                  writing={busy}
                  onGamesWritten={onGamesWritten}
                  onDisconnect={() => void change("Disconnect")}
                />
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
                Connecting lets Zobrist read your public and private studies for
                import in Files.
              </p>
            )}
            {message && (
              <p role="alert" className={refusal}>
                {message}
              </p>
            )}
          </div>
          <div className={provider}>
            <div className={row}>
              <span className={piece}>
                <Construction aria-hidden="true" />
              </span>
              <span className={name}>Chess.com</span>
              <span className={status}>Planned</span>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
