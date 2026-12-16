import {
  ChessKnight,
  ChevronRight,
  ClipboardPaste,
  Grid2X2Plus,
  Link2,
} from "lucide-react";
import { Suspense, use, useActionState, useState } from "react";
import { BoardSettingsForm } from "../board/BoardSettings";
import { openSetup } from "../board/positionSetup";
import { type Change, openTab, type Tab, tabName } from "../board/tabs";
import type { Component, PageApp } from "../component";
import type { PageName } from "../components/list";
import formStyles from "../controls/CollectionPage.module.css";
import { ask } from "../ipc";
import styles from "./PageArea.module.css";

const { quick: stylesQuick } = styles;
const {
  area,
  heading,
  versionLine,
  gameLink,
  pasteForm,
  home,
  linkForm,
  boards,
  boardNumber,
  unsaved,
} = styles;
const { toolbar, button, line, refusal } = formStyles;

const version = ask({ type: "Version" });

function VersionLine() {
  return <p className={versionLine}>zobrist {use(version).version}</p>;
}

/** A component with a page, and the handle that the frame made for it. */
export type Listed = {
  component: Extract<Component, { page: object }>;
  app: PageApp;
};

type Props = {
  page: PageName;
  active?: boolean;
  column?: 1 | 3 | undefined;
  onActivate?: (() => void) | undefined;
  documentPath?: string;
  tabs: readonly Tab[];
  change: (change: Change) => void;
  pages: readonly Listed[];
};

function GameLinkForm({ change }: Pick<Props, "change">) {
  const [link, setLink] = useState("");
  const [reason, submit, pending] = useActionState(async () => {
    const { answer } = await ask({ type: "OpenGameLink", link });
    if (answer.type === "Refused") {
      return answer.reason;
    }
    change({ type: "openTab", game: answer.game, picture: answer.picture });
    return undefined;
  }, undefined);

  return (
    <section className={linkForm} aria-label="Lichess">
      <h2>Lichess</h2>
      <form className={toolbar} action={submit}>
        <Link2 aria-hidden="true" />
        <input
          className={gameLink}
          type="text"
          inputMode="url"
          aria-label="Lichess game link"
          placeholder="Paste a Lichess game link"
          autoComplete="off"
          spellCheck={false}
          value={link}
          onChange={(event) => setLink(event.target.value)}
          disabled={pending}
        />
        <button type="submit" className={button} disabled={pending}>
          Open game link
        </button>
      </form>
      {(pending || reason !== undefined) && (
        <p className={pending ? line : `${line} ${refusal}`} role="status">
          {pending ? "Opening game…" : reason}
        </p>
      )}
    </section>
  );
}

function PasteForm({
  change,
  cancel,
}: Pick<Props, "change"> & { cancel: () => void }) {
  const [text, setText] = useState("");
  const [refused, submit, pending] = useActionState(async () => {
    const { opened } = await ask({ type: "OpenPgnText", text });
    if (opened === null) return true;
    change({
      type: "openTab",
      game: opened.game,
      picture: opened.picture,
      openingProblem: opened.problem,
    });
    return false;
  }, false);

  return (
    <form action={submit} className={pasteForm}>
      <textarea
        aria-label="PGN text"
        placeholder="Paste the game in PGN format"
        spellCheck={false}
        ref={(field) => {
          field?.focus();
        }}
        value={text}
        disabled={pending}
        onChange={(event) => setText(event.target.value)}
      />
      {refused && (
        <p className={`${line} ${refusal}`} role="alert">
          This text holds no game.
        </p>
      )}
      <div className={toolbar}>
        <button type="submit" className={button} disabled={pending}>
          Open as new game
        </button>
        <button
          type="button"
          className={button}
          disabled={pending}
          onClick={cancel}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}

function BoardActions({ change }: Pick<Props, "change">) {
  const [pasting, setPasting] = useState(false);
  const setup = async () => {
    const { game, picture } = await openTab(change);
    await openSetup(game, picture.fen, change);
  };
  return (
    <>
      <h2>Board</h2>
      <fieldset aria-label="Board actions">
        <button type="button" onClick={() => void openTab(change)}>
          <ChessKnight aria-hidden="true" />
          New board
        </button>
        <button
          type="button"
          aria-expanded={pasting}
          onClick={() => setPasting(!pasting)}
        >
          <ClipboardPaste aria-hidden="true" />
          Paste PGN…
        </button>
        <button type="button" onClick={() => void setup()}>
          <Grid2X2Plus aria-hidden="true" />
          Set up position…
        </button>
      </fieldset>

      {pasting && (
        <PasteForm change={change} cancel={() => setPasting(false)} />
      )}
    </>
  );
}

export function PageArea({
  page,
  change,
  pages,
  tabs,
  active = true,
  column,
  onActivate,
  documentPath,
}: Props) {
  const library = page === "Home";
  const [fileFilter, setFileFilter] = useState("");
  const shown = pages.find(({ component }) => component.name === page);
  const files = pages
    .filter(
      ({ component }) =>
        component.name === "Databases" || component.name === "Files",
    )
    .reverse();

  return (
    <main
      className={area}
      data-document={documentPath}
      hidden={!active}
      style={{ gridColumn: column }}
      onPointerDownCapture={onActivate}
      onFocusCapture={onActivate}
      data-focused={column && !onActivate ? "true" : undefined}
    >
      {!documentPath && <h1 className={heading}>{library ? "Files" : page}</h1>}
      {library ? (
        <>
          <details className={stylesQuick}>
            <summary>Board &amp; PGN actions</summary>
            <div className={home}>
              <div>
                <BoardActions change={change} />
                <GameLinkForm change={change} />
                {tabs.length > 0 && (
                  <section className={boards} aria-label="Open boards">
                    <h2>Open boards</h2>
                    <ol>
                      {tabs.map(({ game, picture }, index) => (
                        <li key={game}>
                          <button
                            type="button"
                            onClick={() => change({ type: "showTab", game })}
                          >
                            <span className={boardNumber}>{index + 1}</span>
                            <div>
                              <span>{tabName(picture)}</span>
                              {picture.unsaved && (
                                <span className={unsaved}>Unsaved</span>
                              )}
                              <small>
                                {picture.file
                                  ? `${picture.file.path} · #${picture.file.number}`
                                  : picture.turn === "white"
                                    ? "White to move"
                                    : "Black to move"}
                              </small>
                            </div>
                            <ChevronRight aria-hidden="true" />
                          </button>
                        </li>
                      ))}
                    </ol>
                  </section>
                )}
              </div>
              {pages.map(
                ({ component: { name, home: Home }, app }) =>
                  Home && <Home key={name} app={app} />,
              )}
            </div>
          </details>
          {files.map(
            ({
              component: {
                name,
                page: { view: View },
              },
              app,
            }) => (
              <View
                key={name}
                app={app}
                active={active}
                fileFilter={fileFilter}
                onFileFilterChange={setFileFilter}
              />
            ),
          )}
        </>
      ) : page === "Settings" ? (
        <Suspense>
          <VersionLine />
          <BoardSettingsForm />
        </Suspense>
      ) : shown ? (
        <shown.component.page.view
          app={
            documentPath
              ? {
                  ...shown.app,
                  openOnBoard: (opened) =>
                    change({
                      ...opened,
                      type: "openTab",
                      fromDocument: documentPath,
                      background: opened.background || !active,
                    }),
                }
              : shown.app
          }
          active={active}
          {...(documentPath ? { documentPath } : {})}
        />
      ) : (
        <p className={versionLine}>Coming soon</p>
      )}
    </main>
  );
}
