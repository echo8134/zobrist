import { ArrowLeft, ChevronRight, FolderOpen, Link2, X } from "lucide-react";
import {
  type ReactNode,
  Suspense,
  use,
  useActionState,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { BoardSettingsForm } from "../board/BoardSettings";
import { openSetup } from "../board/positionSetup";
import {
  type Change,
  openTab,
  type Tab,
  type TabKey,
  tabName,
} from "../board/tabs";
import type { Component, FileKind, PageApp } from "../component";
import type { PageName } from "../components/list";
import formStyles from "../controls/CollectionPage.module.css";
import { opensGameInBackground } from "../controls/GameRows";
import { IconButton } from "../controls/IconButton";
import { ask } from "../ipc";
import { Assistant } from "./Assistant";
import { FilesToolbar, type Panel } from "./FilesToolbar";
import { KeyboardShortcuts } from "./KeyboardShortcuts";
import { LibrarySettings } from "./LibrarySettings";
import styles from "./PageArea.module.css";
import { TablebaseSettings } from "./TablebaseSettings";
import { ThemeSettings } from "./Theme";

const { overview, groups, empty, panel, dismiss } = styles;
const {
  area,
  back,
  heading,
  versionLine,
  settings,
  categoryList,
  about,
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
// The request can fail before a page that shows the version is open to handle it.
version.catch(() => {});

function VersionLine() {
  return <p className={versionLine}>zobrist {use(version).version}</p>;
}

const categories = [
  "Board appearance",
  "Theme",
  "Keyboard shortcuts",
  "Local library",
  "Endgame tablebases",
  "About",
] as const;
type Category = (typeof categories)[number];

function Settings({
  onAccountChange,
  onTablebaseFilesChange,
}: {
  onAccountChange: () => void;
  onTablebaseFilesChange: () => void;
}) {
  const [selected, select] = useState<Category>("Board appearance");
  const controls: Record<Category, ReactNode> = {
    "Board appearance": <BoardSettingsForm />,
    Theme: <ThemeSettings />,
    "Keyboard shortcuts": <KeyboardShortcuts />,
    "Local library": <LibrarySettings onAccountChange={onAccountChange} />,
    "Endgame tablebases": (
      <TablebaseSettings onChange={onTablebaseFilesChange} />
    ),
    About: (
      <section className={about} aria-label="About">
        <h2>About</h2>
        <Suspense>
          <VersionLine />
        </Suspense>
      </section>
    ),
  };

  return (
    <div className={settings}>
      <ul className={categoryList} aria-label="Categories">
        {categories.map((category) => (
          <li key={category}>
            <button
              type="button"
              aria-current={category === selected ? "true" : undefined}
              onClick={() => select(category)}
            >
              {category}
            </button>
          </li>
        ))}
      </ul>
      {/* A hidden form stays mounted, so its draft and its running request outlast the visit. */}
      {categories.map((category) => (
        <div key={category} hidden={category !== selected}>
          {controls[category]}
        </div>
      ))}
    </div>
  );
}

/** A component with a page, and the handle that the frame made for it. */
export type Listed = {
  component: Extract<Component, { page: object }> & { name: PageName };
  app: PageApp;
};

type Props = {
  page: PageName;
  onAccountChange?: () => void;
  onTablebaseFilesChange?: () => void;
  active?: boolean;
  column?: 1 | 3 | undefined;
  stacked?: boolean;
  tabKey?: TabKey | undefined;
  onBack?: (() => void) | undefined;
  onActivate?: (() => void) | undefined;
  documentPath?: string;
  tabs: readonly Tab[];
  change: (change: Change) => void;
  pages: readonly Listed[];
};

type FormProps = Pick<Props, "change"> & {
  visible: boolean;
  close: () => void;
};

// Returning to a hidden draft must not give an earlier submission focus again.
function useForeground(visible: boolean) {
  const foreground = useRef(false);
  useLayoutEffect(() => {
    if (!visible) return;
    return () => {
      foreground.current = false;
    };
  }, [visible]);
  return foreground;
}

function GameLinkForm({ change, close, visible }: FormProps) {
  const [link, setLink] = useState("");
  const foreground = useForeground(visible);
  const [reason, submit, pending] = useActionState(async () => {
    foreground.current = true;
    const { answer } = await ask({ type: "OpenGameLink", link });
    if (answer.type === "Refused") {
      return answer.reason;
    }
    change({
      type: "openTab",
      game: answer.game,
      picture: answer.picture,
      background: !foreground.current,
    });
    if (foreground.current) close();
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
          ref={focusField}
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

function PasteForm({ change, close, visible }: FormProps) {
  const [text, setText] = useState("");
  const foreground = useForeground(visible);
  const [refused, submit, pending] = useActionState(async () => {
    foreground.current = true;
    const { opened } = await ask({ type: "OpenPgnText", text });
    if (opened === null) return true;
    change({
      type: "openTab",
      game: opened.game,
      picture: opened.picture,
      openingProblem: opened.problem,
      background: !foreground.current,
    });
    if (foreground.current) close();
    return false;
  }, false);

  return (
    <form action={submit} className={pasteForm}>
      <textarea
        aria-label="PGN text"
        placeholder="Paste the game in PGN format"
        spellCheck={false}
        ref={focusField}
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
          onClick={close}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}

function focusField(field: HTMLElement | null) {
  field?.focus();
}

const messages: Record<FileKind, string> = {
  "All files": "Open a file to get started",
  Favorites: "No favorites yet.",
  Databases: "No databases open.",
  "PGN files": "No PGN files open.",
  Folders: "No folders open.",
};

function FilesOverview({
  change,
  tabs,
  pages,
  active,
}: Pick<Props, "change" | "tabs" | "pages"> & { active: boolean }) {
  const [kind, filter] = useState<FileKind>("All files");
  const [search, query] = useState("");
  const [current, show] = useState<Panel>();
  const databases = pages.find(
    ({ component }) => component.name === "Databases",
  );
  const files = pages.find(({ component }) => component.name === "Files");
  if (!databases || !files) return null;
  const Databases = databases.component.page.view;
  const Files = files.component.page.view;
  const options = { active, fileKind: kind, fileFilter: search };
  const close = () => show(undefined);
  const setup = async () => {
    const { game, picture } = await openTab(change);
    await openSetup(game, picture.fen, change);
  };

  return (
    <Databases
      {...options}
      app={databases.app}
      renderFiles={(database) => (
        <Files
          {...options}
          app={files.app}
          renderFiles={(pgn) => (
            <>
              {active && !database.picker && (
                <FilesToolbar
                  databases={database}
                  pgn={pgn}
                  kind={kind}
                  filter={filter}
                  search={search}
                  query={query}
                  show={show}
                  setup={setup}
                />
              )}
              <div className={overview}>
                {database.picker}
                <div hidden={!!database.picker}>
                  {current && (
                    <div className={panel}>
                      {current === "paste" ? (
                        <PasteForm
                          change={change}
                          close={close}
                          visible={active && !database.picker}
                        />
                      ) : (
                        <>
                          <button
                            type="button"
                            className={dismiss}
                            aria-label="Close panel"
                            onClick={close}
                          >
                            <X aria-hidden="true" />
                          </button>
                          {current === "link" ? (
                            <GameLinkForm
                              change={change}
                              close={close}
                              visible={active && !database.picker}
                            />
                          ) : (
                            <RecentBoards
                              pages={pages}
                              tabs={tabs}
                              change={change}
                            />
                          )}
                        </>
                      )}
                    </div>
                  )}
                  {database.status}
                  <div className={groups}>
                    {database.content}
                    {pgn.content}
                    {database.online}
                  </div>
                  {!database.count &&
                    (!database.online || search.trim()) &&
                    !pgn.count &&
                    !pgn.busy &&
                    (database.ready ||
                      kind === "PGN files" ||
                      kind === "Folders") &&
                    (pgn.ready ||
                      kind === "Databases" ||
                      kind === "Favorites") &&
                    (search.trim() || kind !== "All files" ? (
                      <p className={empty}>
                        {database.online
                          ? "No matching local files."
                          : search.trim()
                            ? "No matching files."
                            : messages[kind]}
                      </p>
                    ) : (
                      <div className="emptyState">
                        <FolderOpen aria-hidden="true" />
                        <h2>{messages[kind]}</h2>
                        <p>
                          Open a PGN or a database, or drop a PGN anywhere in
                          this window.
                        </p>
                        <div>
                          <button
                            type="button"
                            className="actionButton mainButton"
                            disabled={database.busy}
                            onClick={database.open}
                          >
                            Open a file…
                          </button>
                          <button
                            type="button"
                            className="actionButton"
                            disabled={database.busy}
                            onClick={database.create}
                          >
                            Create a database…
                          </button>
                        </div>
                      </div>
                    ))}
                </div>
              </div>
            </>
          )}
        />
      )}
    />
  );
}

function RecentBoards({
  change,
  tabs,
  pages,
}: Pick<Props, "change" | "tabs" | "pages">) {
  return (
    <div className={home}>
      {tabs.length > 0 && (
        <div>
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
        </div>
      )}
      {pages.map(
        ({ component: { name, home: Home }, app }) =>
          Home && <Home key={name} app={app} />,
      )}
    </div>
  );
}

export function PageArea({
  page,
  onAccountChange,
  onTablebaseFilesChange,
  change: dispatch,
  pages: available,
  tabs,
  active = true,
  column,
  stacked,
  tabKey,
  onBack,
  onActivate,
  documentPath,
}: Props) {
  const side =
    column &&
    (stacked
      ? column === 1
        ? "top"
        : "bottom"
      : column === 1
        ? "left"
        : "right");
  const pageId = tabKey && "page" in tabKey ? tabKey.page : undefined;
  const listId = tabKey && "document" in tabKey ? tabKey.document : undefined;
  const target = useMemo(
    () =>
      pageId !== undefined
        ? { page: pageId }
        : listId !== undefined
          ? { document: listId }
          : undefined,
    [pageId, listId],
  );
  const change = useCallback(
    (action: Change) =>
      dispatch(
        target && (action.type === "openTab" || action.type === "openDocument")
          ? { ...action, target }
          : action,
      ),
    [dispatch, target],
  );
  const pages = useMemo(() => {
    if (!target) return available;
    const localPages = available.map(
      ({ component, app }): Listed => ({
        component,
        app: {
          ...app,
          tell: (notice, detail) => {
            // The collection picker can hand a PGN to Files after the original click.
            if (notice === "openPgn" && detail && "path" in detail) {
              for (const local of localPages)
                local.component.page.openPgn?.(detail.path, local.app);
              return;
            }
            app.tell(notice, detail);
          },
          openDocument: (path, title, background = false) =>
            change({
              type: "openDocument",
              document: { path, title, page: component.name },
              background,
            }),
          openOnBoard: (opened) => change({ type: "openTab", ...opened }),
        },
      }),
    );
    return localPages;
  }, [available, change, target]);
  const library = page === "Home";
  const repertoire = page === "Opening repertoire";
  const shown = pages.find(
    ({ component }) => component.name === (repertoire ? "Databases" : page),
  );

  return (
    <main
      className={area}
      data-document={documentPath}
      data-database={(documentPath && page === "Databases") || undefined}
      data-section={documentPath ? undefined : page}
      data-files={library || undefined}
      hidden={!active}
      aria-label={side && `${side[0]?.toUpperCase()}${side.slice(1)} pane`}
      data-pane={side}
      onPointerDownCapture={onActivate}
      onClickCapture={(event) => {
        if (onActivate && !opensGameInBackground(event)) onActivate();
      }}
      onFocusCapture={onActivate}
      data-focused={column && !onActivate ? "true" : undefined}
    >
      {onBack && (
        <div className={back}>
          <IconButton name="Back" icon={ArrowLeft} onClick={onBack} />
        </div>
      )}
      {!documentPath && <h1 className={heading}>{library ? "Files" : page}</h1>}
      {library ? (
        <FilesOverview
          change={change}
          pages={pages}
          tabs={tabs}
          active={active}
        />
      ) : page === "Settings" ? (
        <Settings
          onAccountChange={() => onAccountChange?.()}
          onTablebaseFilesChange={() => onTablebaseFilesChange?.()}
        />
      ) : page === "Assistant" ? (
        <Assistant version={version} />
      ) : repertoire && shown ? (
        <shown.component.page.view
          app={{
            ...shown.app,
            openDocument: (path, title, background = false) =>
              change({
                type: "openDocument",
                document: { page: "Databases", path, title },
                background,
              }),
          }}
          fileKind="Opening repertoire"
          renderFiles={({ status, content, ready, busy, count }) => (
            <div className={overview}>
              {status}
              {ready && !busy && !count && (
                <p className={empty}>
                  In Files, open the menu next to a database. Under Use as,
                  choose White repertoire, Black repertoire or Repertoire for
                  both colors.
                </p>
              )}
              <div className={groups}>{content}</div>
            </div>
          )}
        />
      ) : (
        shown && (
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
            active={active && (!documentPath || !onActivate)}
            selectBeforeOpen={!!tabKey}
            {...(documentPath ? { documentPath } : {})}
          />
        )
      )}
    </main>
  );
}
