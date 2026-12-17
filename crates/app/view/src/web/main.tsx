import "@fontsource-variable/inter";
import "./web.css";
import { ArrowRight, BookOpen, Database, KeyRound, LogOut } from "lucide-react";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { IconButton } from "../controls/IconButton";
import { Analyses, type Editor, hasChanges } from "./Analyses";
import { type Client, client, message, type User } from "./api";
import { References } from "./References";

type Session = { api: Client; user: User };

function Brand() {
  return (
    <strong className="brand">
      <img src="/pieces/cburnett/wN.svg" alt="" />
      zobrist
    </strong>
  );
}

function App() {
  const [session, setSession] = useState<Session>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  if (session)
    return <Workspace {...session} signOut={() => setSession(undefined)} />;

  return (
    <main className="login">
      <form
        autoComplete="off"
        onSubmit={async (event) => {
          event.preventDefault();
          const code = String(
            new FormData(event.currentTarget).get("code"),
          ).trim();
          if (!code) {
            setError("Enter your access code.");
            return;
          }
          const api = client(code);
          setError("");
          setPending(true);
          try {
            setSession({ api, user: await api.me() });
          } catch (error) {
            setError(message(error));
          } finally {
            setPending(false);
          }
        }}
      >
        <Brand />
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
        {error && <p role="alert">{error}</p>}
        <button className="primary" type="submit" disabled={pending}>
          {pending ? "Signing in…" : "Sign in"} <ArrowRight />
        </button>
      </form>
    </main>
  );
}

function Workspace({ api, user, signOut }: Session & { signOut: () => void }) {
  const [showAnalyses, setShowAnalyses] = useState(false);
  const [editor, setEditor] = useState<Editor>();
  const [saving, setSaving] = useState(false);
  const dirty = hasChanges(editor);
  useEffect(() => api.watchErrors(window), [api]);
  useEffect(() => {
    if (!dirty && !saving) return;
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty, saving]);

  return (
    <>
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
        <IconButton
          name="Sign out"
          icon={LogOut}
          disabled={saving}
          onClick={() => {
            if (
              !dirty ||
              window.confirm("Discard unsaved changes and sign out?")
            )
              signOut();
          }}
        />
      </header>
      <main>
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
    </>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("Missing root in web.html");
createRoot(root).render(<App />);
