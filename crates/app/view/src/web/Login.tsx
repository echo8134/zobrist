import { ArrowRight, KeyRound } from "lucide-react";
import { useState } from "react";
import { type Client, client, message, type User } from "./api";

export type Session = { api: Client; user: User };

export function loginMessage(result: string | null) {
  if (result === null) return "";
  if (result === "cancelled") return "Google sign-in was cancelled.";
  if (result === "denied") return "Google sign-in was denied.";
  return "Google sign-in failed. Try again.";
}

export function Brand() {
  return (
    <strong className="brand">
      <img src="/pieces/cburnett/wN.svg" alt="" />
      zobrist
    </strong>
  );
}

type Props = {
  google: boolean;
  resume?: boolean;
  error: string;
  signIn: (session: Session) => void;
};

export function Login({ google, resume, error, signIn }: Props) {
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState(error);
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
    <main className="login">
      <div>
        <Brand />
        {google && (
          <form action="/auth/google" method="post">
            <button type="submit" className="google" disabled={pending}>
              Sign in with Google
            </button>
          </form>
        )}
        {notice && <p role="alert">{notice}</p>}
        <form
          autoComplete="off"
          onSubmit={async (event) => {
            event.preventDefault();
            const code = String(
              new FormData(event.currentTarget).get("code"),
            ).trim();
            if (!code) {
              setNotice("Enter your access code.");
              return;
            }
            const api = client(code);
            setNotice("");
            setPending(true);
            try {
              signIn({ api, user: await api.me() });
            } catch (error) {
              setNotice(message(error));
            } finally {
              setPending(false);
            }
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
      </div>
    </main>
  );
}
