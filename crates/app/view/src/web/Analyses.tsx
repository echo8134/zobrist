import { BookOpen, History, RefreshCw, Save, X } from "lucide-react";
import { useEffect, useState } from "react";
import { IconButton } from "../controls/IconButton";
import {
  type Analysis,
  ApiError,
  type Client,
  type Draft,
  type Library,
  message,
} from "./api";

export type Editor = Draft & {
  current?: Analysis;
  conflict?: string;
  saving?: Promise<Analysis>;
};

export function hasChanges(editor?: Editor) {
  return (
    !!editor &&
    (editor.title !== editor.current?.title ||
      editor.pgn !== editor.current?.pgn)
  );
}

export function afterConflict(editor: Editor, preview?: Analysis): Editor {
  if (!preview) return { ...editor, conflict: "Your edits are still here." };
  if (hasChanges(editor)) {
    return {
      ...editor,
      conflict: `Version ${preview.version} was not restored. You are viewing your unsaved edits from before the preview.`,
    };
  }
  return {
    ...editor,
    title: preview.title,
    pgn: preview.pgn,
    conflict: `Version ${preview.version} was not restored. Its title and PGN are shown here.`,
  };
}

type Props = {
  api: Client;
  editor: Editor | undefined;
  edit: (editor?: Editor) => void;
};

export function Analyses({ api, editor, edit }: Props) {
  const [library, setLibrary] = useState<Library>();
  const [reload, setReload] = useState(0);
  const [listError, setListError] = useState("");
  const listNotice = listError || library?.warning;
  const [reading, setReading] = useState<{
    id: string;
    version: number | undefined;
  }>();
  const [preview, setPreview] = useState<Analysis>();
  const [error, setError] = useState("");
  const current = editor?.current;
  const saving = !!editor?.saving;
  const busy = !!reading || saving;
  const dirty = hasChanges(editor);

  useEffect(() => {
    let active = true;
    setListError("");
    api.analyses().then(
      (result) => {
        if (active) setLibrary(result);
      },
      (error) => {
        if (active) setListError(message(error));
      },
    );
    return () => {
      active = false;
    };
  }, [api, reload]);

  function close() {
    if (dirty && !window.confirm("Discard unsaved changes?")) return;
    edit();
    setPreview(undefined);
    setError("");
  }

  function read(id: string, version?: number) {
    if (
      !version &&
      dirty &&
      !window.confirm("Discard unsaved changes and open the latest version?")
    )
      return;
    setError("");
    setReading({ id, version });
  }

  useEffect(() => {
    if (!reading) return;
    const controller = new AbortController();
    const { signal } = controller;
    const { id, version } = reading;
    api.analysis(id, version, signal).then(
      (result) => {
        if (signal.aborted) return;
        setReading(undefined);
        if (version) {
          setPreview(result);
        } else {
          setPreview(undefined);
          edit({ current: result, title: result.title, pgn: result.pgn });
        }
      },
      (error) => {
        if (signal.aborted) return;
        setReading(undefined);
        setError(message(error));
      },
    );
    return () => controller.abort();
  }, [api, reading, edit]);

  async function save(draft: Draft, copy = false) {
    if (!editor) return;
    if (
      preview &&
      !window.confirm(
        `Restore version ${preview.version} as a new version?${dirty ? " Unsaved changes will be discarded." : ""}`,
      )
    )
      return;
    const saving = api.save(draft, copy ? undefined : current);
    edit({ ...editor, saving });
    setError("");
    try {
      const result = await saving;
      edit({ current: result, title: result.title, pgn: result.pgn });
      setPreview(undefined);
      setReload((count) => count + 1);
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        edit(afterConflict(editor, preview));
        setPreview(undefined);
        setReload((count) => count + 1);
      } else {
        edit(editor);
        if (error instanceof ApiError && error.status >= 500) {
          const reference = error.reference
            ? ` Reference ${error.reference}.`
            : "";
          setError(
            `We couldn't save your changes. Keep this tab open.${reference}`,
          );
        } else {
          setError(message(error));
        }
      }
    }
  }

  return (
    <div className="analyses workspace">
      <section className="library panel" aria-label="My analyses">
        <div className="bar">
          <h2>My analyses</h2>
          <IconButton
            name="Refresh analyses"
            icon={RefreshCw}
            disabled={busy}
            onClick={() => setReload(reload + 1)}
          />
        </div>
        {listNotice && (
          <p className="notice" role="alert">
            {listNotice}
          </p>
        )}
        {!listNotice && !library && (
          <p className="notice" role="status">
            Loading analyses…
          </p>
        )}
        {!listNotice && library?.items.length === 0 && (
          <p className="notice">No saved analyses.</p>
        )}
        <div className="rows">
          {library?.items.map(({ id, title, version }) => (
            <button
              type="button"
              className="analysisRow"
              key={id}
              disabled={busy}
              aria-current={current?.id === id}
              title={title}
              onClick={() => read(id)}
            >
              <span className="truncate">{title}</span> <span>v{version}</span>
            </button>
          ))}
        </div>
      </section>
      {editor ? (
        <form
          className="editor panel"
          onSubmit={(event) => {
            event.preventDefault();
            if (!busy && !editor.conflict && (dirty || preview))
              void save(preview ?? editor);
          }}
        >
          <div className="bar">
            <h2>{current ? "Analysis" : "New analysis"}</h2>
            {current && !editor.conflict && (
              <label className="history">
                <History />
                <select
                  aria-label="Version"
                  disabled={busy || current.version === 1}
                  value={preview?.version ?? current.version}
                  onChange={(event) => {
                    const version = Number(event.target.value);
                    if (version === current.version) {
                      setPreview(undefined);
                      setError("");
                    } else read(current.id, version);
                  }}
                >
                  {Array.from({ length: current.version }, (_, index) => (
                    <option
                      key={current.version - index}
                      value={current.version - index}
                    >
                      Version {current.version - index}
                      {index === 0 ? " (current)" : ""}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <IconButton
              name="Close analysis"
              icon={X}
              disabled={busy}
              onClick={close}
            />
          </div>
          <label>
            Title
            <input
              required
              value={(preview ?? editor).title}
              readOnly={busy || !!preview}
              onChange={(event) =>
                edit({ ...editor, title: event.target.value })
              }
            />
          </label>
          <label className="pgn">
            PGN
            <textarea
              required
              value={(preview ?? editor).pgn}
              readOnly={busy || !!preview}
              spellCheck={false}
              onChange={(event) => edit({ ...editor, pgn: event.target.value })}
            />
          </label>
          {error && <p role="alert">{error}</p>}
          {editor.conflict && (
            <p role="alert">
              A newer version exists. {editor.conflict} Save a copy or reload
              the latest version.
            </p>
          )}
          <div className="actions">
            {editor.conflict && current ? (
              <>
                <button
                  type="button"
                  className="actionButton"
                  disabled={busy}
                  onClick={() => read(current.id)}
                >
                  Reload latest
                </button>
                <button
                  type="button"
                  className="primary"
                  disabled={busy}
                  onClick={() => void save(editor, true)}
                >
                  Save a copy
                </button>
              </>
            ) : (
              <>
                <span role="status">
                  {reading
                    ? "Loading…"
                    : saving
                      ? "Saving…"
                      : preview
                        ? "Read-only preview"
                        : dirty
                          ? "Unsaved changes"
                          : `Saved · v${current?.version}`}
                </span>
                <button
                  type="submit"
                  className="primary"
                  disabled={busy || (!dirty && !preview)}
                >
                  {preview ? (
                    <>
                      <History /> Restore version {preview.version}
                    </>
                  ) : (
                    <>
                      <Save /> Save analysis
                    </>
                  )}
                </button>
              </>
            )}
          </div>
        </form>
      ) : (
        <div className="empty panel">
          <BookOpen />
          <p>
            Open a saved analysis or choose <strong>Analyze game</strong> in a
            reference game.
          </p>
          {error && <p role="alert">{error}</p>}
          {reading && <p role="status">Opening…</p>}
        </div>
      )}
    </div>
  );
}
