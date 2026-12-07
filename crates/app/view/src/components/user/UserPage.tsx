import { ChessKnight, ChevronDown, Construction, Monitor } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { LichessAction } from "../../generated/LichessAction";
import type { LichessRow } from "../../generated/LichessRow";
import { ask, errorText } from "../../ipc";
import { LichessDownload } from "./LichessDownload";
import styles from "./UserPage.module.css";

const {
  piece,
  name,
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
let lastAction: Promise<unknown> = Promise.resolve();

export function UserPage({
  onGamesWritten,
}: {
  onGamesWritten: (path: string) => void;
}) {
  const [account, setAccount] = useState<LichessRow>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const generation = useRef(0);

  useEffect(() => {
    if (busy) return;
    const current = ++generation.current;
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      try {
        await lastAction.catch(() => {});
        const { row } = await ask({ type: "LichessAccount", action: "State" });
        if (generation.current !== current) return;
        setAccount(row);
        if (row.state === "Waiting") timer = setTimeout(read, 150);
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
  }, [busy]);

  async function change(action: LichessAction) {
    ++generation.current;
    setBusy(true);
    setError("");
    try {
      const result = ask({ type: "LichessAccount", action });
      lastAction = result;
      setAccount((await result).row);
    } catch (reason) {
      setAccount(undefined);
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  }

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
                  can add the same game twice.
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
