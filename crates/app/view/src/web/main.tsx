import "@fontsource-variable/inter";
import "./web.css";
import { BookOpen, Database, LogOut } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { IconButton } from "../controls/IconButton";
import { Analyses, type Editor, hasChanges } from "./Analyses";
import { type Client, message, readSession } from "./api";
import {
  type LockedDraft,
  Login,
  loginMessage,
  openSession,
  type Session,
} from "./Login";
import { References } from "./References";

const initialError = loginMessage(
  new URLSearchParams(location.search).get("login"),
);
if (initialError) history.replaceState(null, "", location.pathname);

function App() {
  const [session, setSession] = useState<
    | Session
    | {
        error: string;
        resume?: boolean;
        draft?: LockedDraft & { method: "google" | "code" };
      }
  >();
  const [google, setGoogle] = useState(false);
  const api = session && "api" in session ? session.api : undefined;
  const draft = session && "draft" in session ? session.draft : undefined;
  const signOut = useCallback(() => setSession({ error: "" }), []);
  const expired = useCallback((api: Client, error: string) => {
    setSession((current) => {
      if (!current || !("api" in current) || current.api !== api)
        return current;
      if (!current.editor || !hasChanges(current.editor)) return { error };
      return {
        error,
        draft: {
          owner: current.user.id,
          editor: current.editor,
          method: api.nonce ? "google" : "code",
        },
      };
    });
  }, []);
  const edit = useCallback(
    (editor?: Editor) => {
      setSession((current) =>
        current && "api" in current && current.api === api
          ? { ...current, editor }
          : current,
      );
    },
    [api],
  );

  useUnloadWarning(!!draft);

  useEffect(() => {
    async function resume() {
      try {
        const { google, nonce, expiresAt } = await readSession();
        setGoogle(google);
        if (google) {
          const tabs = new BroadcastChannel("zobrist-session");
          tabs.postMessage("check");
          tabs.close();
        }
        if (!nonce || initialError) {
          setSession({ error: initialError, resume: !!nonce });
          return;
        }
        setSession(await openSession({ nonce, expiresAt }, expired));
      } catch (error) {
        setSession({ error: initialError || message(error) });
      }
    }
    void resume();
  }, [expired]);

  if (!session)
    return (
      <main className="login">
        <h1 className="brand">Zobrist</h1>
      </main>
    );
  if ("api" in session)
    return <Workspace {...session} edit={edit} signOut={signOut} />;
  return (
    <Login
      google={google}
      resume={session.resume ?? false}
      error={session.error}
      recovery={draft?.method}
      signIn={async (credentials) => {
        const next = await openSession(credentials, expired, draft);
        if (!next) return false;
        setSession(next);
        return true;
      }}
    />
  );
}

function warn(event: BeforeUnloadEvent) {
  event.preventDefault();
  event.returnValue = true;
}

function useUnloadWarning(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [enabled]);
}

function Workspace({
  api,
  user,
  editor,
  edit,
  signOut,
}: Session & { edit: (editor?: Editor) => void; signOut: () => void }) {
  const [showAnalyses, setShowAnalyses] = useState(!!editor);
  const [pending, setPending] = useState(false);
  const saving = !!editor?.saving || pending;
  const [expiring, setExpiring] = useState(false);
  const [status, setStatus] = useState<"ready" | "checking" | "offline">(
    "ready",
  );
  const [retry, setRetry] = useState(0);
  const dirty = hasChanges(editor);
  useEffect(() => api.watchErrors(window), [api]);
  useEffect(() => api.watchSession(() => setExpiring(true)), [api]);
  useEffect(() => {
    if (!api.nonce) {
      const leave = () => flushSync(signOut);
      window.addEventListener("pagehide", leave);
      return () => window.removeEventListener("pagehide", leave);
    }
    let check: AbortController | undefined;
    function hide() {
      check?.abort();
      // Hide private content before the browser freezes a back/forward snapshot.
      flushSync(() => setStatus("checking"));
    }
    async function validate() {
      if (document.hidden) return;
      check?.abort();
      check = new AbortController();
      const { signal } = check;
      try {
        await api.me(signal);
        if (!signal.aborted) setStatus("ready");
      } catch {
        if (!signal.aborted) setStatus("offline");
      }
    }
    function visibility() {
      if (document.hidden) hide();
      else void validate();
    }
    const tabs = new BroadcastChannel("zobrist-session");
    tabs.onmessage = validate;
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", validate);
    window.addEventListener("focus", validate);
    document.addEventListener("visibilitychange", visibility);
    if (retry) void validate();
    return () => {
      check?.abort();
      tabs.close();
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", validate);
      window.removeEventListener("focus", validate);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [api, retry, signOut]);
  useUnloadWarning(dirty || saving);
  // The desktop Light theme while the system asks for light. The sign-in card keeps its own rules.
  useLayoutEffect(() => {
    const light = window.matchMedia("(prefers-color-scheme: light)");
    const page = document.documentElement;
    const follow = () => {
      if (light.matches) page.setAttribute("data-theme", "light");
      else page.removeAttribute("data-theme");
    };
    follow();
    light.addEventListener("change", follow);
    return () => {
      light.removeEventListener("change", follow);
      page.removeAttribute("data-theme");
    };
  }, []);

  return (
    <>
      {status === "offline" && (
        <p className="notice" role="alert">
          Could not verify your session.{" "}
          <button type="button" onClick={() => setRetry(retry + 1)}>
            Try again
          </button>
        </p>
      )}
      <div hidden={status !== "ready"}>
        <header className="top">
          <strong className="brand">Zobrist</strong>
          <nav>
            <button
              type="button"
              aria-pressed={!showAnalyses}
              disabled={saving}
              onClick={() => setShowAnalyses(false)}
            >
              <Database /> References
            </button>
            <button
              type="button"
              aria-pressed={showAnalyses}
              onClick={() => setShowAnalyses(true)}
            >
              <BookOpen /> My analyses{" "}
              {dirty && <span className="dot" title="Unsaved changes" />}
            </button>
          </nav>
          <span className="user truncate" title={user.name}>
            {user.name}
          </span>
          <form action="/auth/logout" method="post" autoComplete="off">
            {api.nonce && (
              <input type="hidden" name="nonce" value={api.nonce} />
            )}
            <IconButton
              name="Sign out"
              icon={LogOut}
              disabled={saving}
              onClick={(event) => {
                if (
                  dirty &&
                  !window.confirm("Discard unsaved changes and sign out?")
                )
                  return;
                if (!api.nonce) return signOut();
                edit();
                api.notifySignOut();
                window.removeEventListener("beforeunload", warn);
                event.currentTarget.form?.requestSubmit();
              }}
            />
          </form>
        </header>
        <main>
          {expiring && dirty && !saving && (
            <p className="notice" role="alert">
              Your session ends in less than a minute. Save your changes now.
            </p>
          )}
          <div hidden={showAnalyses}>
            <References
              api={api}
              collections={user.collections}
              shown={!showAnalyses && status === "ready"}
              analyze={(game, ply) => {
                if (
                  dirty &&
                  !window.confirm(
                    "Discard unsaved changes and start a new analysis?",
                  )
                )
                  return;
                window.scrollTo(0, 0);
                edit({
                  title: `${game.white} vs ${game.black}`,
                  pgn: game.pgn,
                  place: Array.from({ length: ply }, () => 0),
                });
                setShowAnalyses(true);
              }}
            />
          </div>
          {showAnalyses && (
            <Analyses
              api={api}
              editor={editor}
              edit={edit}
              shown={status === "ready"}
              onPending={setPending}
            />
          )}
        </main>
      </div>
    </>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("Missing root in web.html");
createRoot(root).render(<App />);
