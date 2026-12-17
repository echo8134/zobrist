import "@fontsource-variable/inter";
import "./web.css";
import { BookOpen, Database, LogOut } from "lucide-react";
import { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { IconButton } from "../controls/IconButton";
import { Analyses, type Editor, hasChanges } from "./Analyses";
import { client, message, readSession } from "./api";
import { Brand, Login, loginMessage, type Session } from "./Login";
import { References } from "./References";

const initialError = loginMessage(
  new URLSearchParams(location.search).get("login"),
);
if (initialError) history.replaceState(null, "", location.pathname);

function App() {
  const [session, setSession] = useState<
    Session | { error: string; resume?: boolean }
  >();
  const [google, setGoogle] = useState(false);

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
        const api = client({
          nonce,
          expiresAt,
          expired(error) {
            setSession((current) =>
              current && "api" in current && current.api === api
                ? { error }
                : current,
            );
          },
        });
        setSession({ api, user: await api.me() });
      } catch (error) {
        setSession({ error: initialError || message(error) });
      }
    }
    void resume();
  }, []);

  if (!session)
    return (
      <main className="login">
        <Brand />
      </main>
    );
  if ("api" in session)
    return <Workspace {...session} signOut={() => setSession({ error: "" })} />;
  return <Login google={google} {...session} signIn={setSession} />;
}

function warn(event: BeforeUnloadEvent) {
  event.preventDefault();
  event.returnValue = true;
}

function Workspace({ api, user, signOut }: Session & { signOut: () => void }) {
  const [showAnalyses, setShowAnalyses] = useState(false);
  const [editor, setEditor] = useState<Editor>();
  const [saving, setSaving] = useState(false);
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
  useEffect(() => {
    if (!dirty && !saving) return;
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty, saving]);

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
          <Brand />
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
              analyze={(game) => {
                if (
                  dirty &&
                  !window.confirm(
                    "Discard unsaved changes and start a new analysis?",
                  )
                )
                  return;
                window.scrollTo(0, 0);
                setEditor({
                  title: `${game.white} vs ${game.black}`,
                  pgn: game.pgn,
                });
                setShowAnalyses(true);
              }}
            />
          </div>
          {showAnalyses && (
            <Analyses
              api={api}
              editor={editor}
              edit={setEditor}
              saving={saving}
              setSaving={setSaving}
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
