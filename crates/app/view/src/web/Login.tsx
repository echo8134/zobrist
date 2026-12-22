import { ArrowRight, KeyRound } from "lucide-react";
import { useState } from "react";
import type { Editor } from "./Analyses";
import {
  type BrowserSession,
  type Client,
  client,
  message,
  readSession,
  type User,
} from "./api";
import { Brand, MissedMate, PublicHeader } from "./Public";

export type Session = { api: Client; user: User; editor?: Editor | undefined };
export type LockedDraft = { owner: string; editor: Editor };

export async function openSession(
  credentials: string | BrowserSession,
  expired: (api: Client, error: string) => void,
  draft?: LockedDraft,
): Promise<Session | undefined> {
  const api = client(credentials, (error) => expired(api, error));
  // Keep the same sign-out channel open from verification through the workspace.
  const stop = api.watchSignOut();
  try {
    let editor = draft?.editor;
    if (editor?.saving) {
      const { saving, ...unsaved } = editor;
      const current = await saving.catch(() => undefined);
      editor = current
        ? { current, title: current.title, pgn: current.pgn }
        : unsaved;
    }
    const user = await api.me();
    if (draft && (!user.id || user.id !== draft.owner)) {
      stop();
      return;
    }
    return { api, user, editor };
  } catch (error) {
    stop();
    throw error;
  }
}

export function loginMessage(result: string | null) {
  if (result === null) return "";
  if (result === "cancelled") return "Google sign-in was cancelled.";
  if (result === "denied") return "Google sign-in was denied.";
  return "Google sign-in failed. Try again.";
}

type Props = {
  google: boolean;
  resume?: boolean;
  error: string;
  recovery?: "google" | "code" | undefined;
  signIn: (credentials: string | BrowserSession) => Promise<boolean>;
};

export function Login({ google, resume, recovery, error, signIn }: Props) {
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState(error);
  const recoverGoogle = recovery === "google";

  async function submit(code?: string) {
    setNotice("");
    setPending(true);
    try {
      const credentials = code ?? (await readSession());
      if (typeof credentials !== "string" && !credentials.nonce) {
        setNotice("Sign in with Google first, then return to this tab.");
      } else if (!(await signIn(credentials))) {
        setNotice(
          recoverGoogle
            ? "Sign out of the other account in the new tab, then sign in with the original account."
            : "Sign in with the same account to continue.",
        );
      }
    } catch (error) {
      setNotice(message(error));
    } finally {
      setPending(false);
    }
  }

  if (resume)
    return (
      <main className="login">
        <div>
          <Brand />
          <p>There is already a Google session in this browser.</p>
          <form action="/" method="get">
            <button type="submit" className="primary">
              Continue existing session
            </button>
          </form>
        </div>
      </main>
    );
  return (
    <div className={recovery ? undefined : "public"}>
      {!recovery && <PublicHeader />}
      <main className="login">
        <div>
          {recovery ? (
            <>
              <Brand />
              <p>
                Keep this tab open to recover your edits.{" "}
                {recoverGoogle
                  ? "Sign in with the same Google account in the new tab, then return here."
                  : "Enter the access code for the same account."}
              </p>
            </>
          ) : (
            <>
              <h1 tabIndex={-1}>Sign in</h1>
              <p>Search reference games and save your own analyses.</p>
            </>
          )}
          {google && recovery !== "code" && (
            <form
              action="/auth/google"
              method="post"
              target={recoverGoogle ? "_blank" : undefined}
              rel={recoverGoogle ? "noopener" : undefined}
            >
              <button type="submit" className="google" disabled={pending}>
                Sign in with Google
              </button>
            </form>
          )}
          {notice && <p role="alert">{notice}</p>}
          {recoverGoogle ? (
            <button
              type="button"
              className="primary"
              disabled={pending}
              onClick={() => void submit()}
            >
              Continue in this tab
            </button>
          ) : (
            <form
              autoComplete="off"
              onSubmit={(event) => {
                event.preventDefault();
                const code = String(
                  new FormData(event.currentTarget).get("code"),
                ).trim();
                if (!code) {
                  setNotice("Enter your access code.");
                  return;
                }
                void submit(code);
              }}
            >
              <label>
                <span>
                  <KeyRound /> Personal access code
                </span>
                <input
                  name="code"
                  type="password"
                  autoComplete="off"
                  required
                  disabled={pending}
                />
              </label>
              <button className="primary" type="submit" disabled={pending}>
                {pending ? "Signing in…" : "Sign in"} <ArrowRight />
              </button>
            </form>
          )}
          {!recovery && (
            <p className="newcomer">
              No code yet? Ask the person who runs this server. The guide and
              the desktop app need no account.
            </p>
          )}
        </div>
        {!recovery && <MissedMate />}
      </main>
    </div>
  );
}
