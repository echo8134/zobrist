import {
  BookOpen,
  ChessKnight,
  Database,
  Ellipsis,
  GraduationCap,
  type LucideIcon,
  Mail,
  Star,
  UserRound,
} from "lucide-react";
import { type MouseEvent, useState } from "react";
import type { FileOptions } from "../../component";
import files from "../../controls/CollectionPage.module.css";
import { FileGroup } from "../../controls/FileGroup";
import { Menu, type MenuPoint } from "../../controls/Menu";
import { searchText } from "../../controls/searchText";
import type { CollectionCard } from "../../generated/CollectionCard";
import type { CollectionRole } from "../../generated/CollectionRole";
import type { CollectionTag } from "../../generated/CollectionTag";
import type { DatabaseEntry } from "../../generated/DatabaseEntry";
import type { Side } from "../../generated/Side";
import type { TagEdit } from "../../generated/TagEdit";
import { ask, errorText } from "../../ipc";
import page from "./Library.module.css";

export const blankCard: CollectionCard = {
  title: "",
  role: "General",
  favorite: false,
  searches: [],
};
export type Cards = Record<string, CollectionCard>;

const repertoireRoles = {
  white: "WhiteRepertoire",
  black: "BlackRepertoire",
} as const;

export function isRepertoireFor(side: Side, role: CollectionRole | undefined) {
  return role === repertoireRoles[side] || role === "BothRepertoire";
}

function isRepertoire(role: CollectionRole) {
  return isRepertoireFor("white", role) || isRepertoireFor("black", role);
}

const {
  library: pageLibrary,
  groups: pageGroups,
  open: pageOpen,
  name: pageName,
  choices: pageChoices,
  shown: pageShown,
} = page;
const {
  line: filesLine,
  confirmation: filesConfirmation,
  title: filesTitle,
  pathText: filesPathText,
  confirmationActions: filesConfirmationActions,
  button: filesButton,
} = files;
const roles = [
  ["MyGames", "My games", UserRound],
  [repertoireRoles.white, "White repertoire", ChessKnight],
  [repertoireRoles.black, "Black repertoire", ChessKnight],
  ["BothRepertoire", "Repertoire for both colors", ChessKnight],
  ["Training", "Training", GraduationCap],
  ["Correspondence", "Correspondence", Mail],
  ["Reference", "Reference", BookOpen],
  ["General", "General", Database],
] as const satisfies readonly [CollectionRole, string, LucideIcon][];

type Props = {
  listing: ReturnType<typeof groupCollections>;
  entries: DatabaseEntry[];
  cards: Cards;
  tags: readonly CollectionTag[];
  busy: boolean;
  inspect: (path: string, background?: boolean) => void;
  save: (path: string, card: CollectionCard) => void;
  editTags: (edit: TagEdit) => void;
  remove: (path: string) => void;
  compose: (paths: string[], name?: string, backup?: boolean) => void;
  train: (path: string) => void;
};
type Active = {
  entry: DatabaseEntry;
  point: MenuPoint;
  submenu?: string | null;
  trigger: HTMLElement;
};
type Edit = { entry: DatabaseEntry; kind: "Rename" | "Merge" | "Tag" };
const editTitles = {
  Rename: "Rename in Files",
  Merge: "Merge into a new collection",
  Tag: "New tag",
};
const editActions = {
  Rename: "Save",
  Merge: "Choose destination…",
  Tag: "Create tag",
};

export function displayName(entry: DatabaseEntry, card: CollectionCard) {
  return card.title || entry.name.replace(/\.zobrist$/i, "") || entry.name;
}
/** The day on the player's clock, such as 2026-12-24. */
function isoDay(date: Date) {
  const two = (number: number) => String(number).padStart(2, "0");
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}
function tagNames(tags: readonly CollectionTag[], path: string) {
  return tags.flatMap(({ name, collections }) =>
    collections.includes(path) ? [name] : [],
  );
}
export function groupCollections(
  entries: DatabaseEntry[],
  cards: Cards,
  search: string,
  kind: FileOptions["fileKind"],
  tags: readonly CollectionTag[] = [],
) {
  const needle = searchText(search.trim());
  const names = new Map<string, number>();
  const groups = new Map<string, DatabaseEntry[]>();
  let count = 0;
  for (const entry of entries) {
    const card = cards[entry.path] ?? blankCard;
    if (kind === "Opening repertoire" && !isRepertoire(card.role)) continue;
    const name = displayName(entry, card);
    names.set(name, (names.get(name) ?? 0) + 1);
    const label = roles.find(([role]) => role === card.role)?.[1];
    if (
      kind === "PGN files" ||
      kind === "Folders" ||
      (kind === "Favorites" && !card.favorite) ||
      ![
        name,
        entry.name,
        entry.path,
        label,
        ...tagNames(tags, entry.path),
      ].some((value) => value && searchText(value).includes(needle))
    )
      continue;
    count++;
    const key = card.role;
    const group = groups.get(key) ?? [];
    group.push(entry);
    groups.set(key, group);
  }

  return {
    groups,
    names,
    count,
    searching: !!needle,
    repertoire: kind === "Opening repertoire",
  };
}

export function Library({
  listing: { groups, names, searching, repertoire },
  entries,
  cards,
  tags,
  busy,
  inspect,
  save,
  editTags,
  remove,
  compose,
  train,
}: Props) {
  const [menu, setMenu] = useState<Active>();
  const [revealError, setRevealError] = useState<{
    path: string;
    message: string;
  }>();
  const [edit, setEdit] = useState<Edit>();
  const [hasSources, setHasSources] = useState(false);
  function show(entry: DatabaseEntry, event: MouseEvent<HTMLElement>) {
    event.preventDefault();
    if (busy) return;
    setRevealError(undefined);
    const trigger = event.currentTarget;
    const rect = trigger.getBoundingClientRect();
    const point =
      event.type === "contextmenu" && event.clientX
        ? { x: event.clientX, y: event.clientY }
        : { x: rect.left, y: rect.bottom };
    setMenu({ entry, point, trigger });
  }
  const selected = menu?.entry;
  const selectedCard = selected
    ? (cards[selected.path] ?? blankCard)
    : blankCard;
  const selectedName = selected ? displayName(selected, selectedCard) : "";
  return (
    <section className={pageLibrary} aria-label="Collections">
      <div className={pageGroups}>
        {roles.map(([key, label]) => {
          const group = groups.get(key) ?? [];
          if (
            repertoire &&
            !busy &&
            groups.size === 1 &&
            !group.length &&
            !groups.has("BothRepertoire") &&
            (key === repertoireRoles.white || key === repertoireRoles.black)
          )
            return (
              <p key={key} className={filesLine}>
                In Files, open a database menu and choose Use as → {label}.
              </p>
            );
          return (
            <FileGroup
              key={key}
              label={label}
              count={group.length}
              searching={searching}
            >
              <ul>
                {group.map((entry) => {
                  const { path } = entry;
                  const card = cards[path] ?? blankCard;
                  const name = card.title || entry.name;
                  const Icon =
                    roles.find(([value]) => value === card.role)?.[2] ??
                    Database;
                  const display = displayName(entry, card);
                  const subtitle = (names.get(display) ?? 0) > 1 ? path : "";
                  const assigned = tagNames(tags, path);
                  const openButton = (
                    <button
                      type="button"
                      className={pageOpen}
                      aria-label={name}
                      aria-description={path}
                      disabled={busy}
                      onClick={(event) =>
                        inspect(path, event.ctrlKey || event.metaKey)
                      }
                      onMouseDown={(event) => {
                        if (event.button === 1) event.preventDefault();
                      }}
                      onAuxClick={(event) => {
                        if (event.button === 1) {
                          event.preventDefault();
                          inspect(path, true);
                        }
                      }}
                    >
                      <Icon aria-hidden="true" />
                      <span>
                        {display}
                        {subtitle && <small>{subtitle}</small>}
                        {assigned.length > 0 && (
                          <small data-tags="">{assigned.join(" · ")}</small>
                        )}
                      </span>
                    </button>
                  );
                  if (repertoire)
                    return (
                      <li key={path}>
                        {openButton}
                        <button
                          type="button"
                          aria-label={`Train ${name}`}
                          aria-description={subtitle || undefined}
                          disabled={busy}
                          onClick={() => train(path)}
                        >
                          <GraduationCap aria-hidden="true" />
                          Train
                        </button>
                      </li>
                    );
                  const favorite = () =>
                    save(path, { ...card, favorite: !card.favorite });
                  return (
                    <li
                      key={path}
                      onContextMenu={(event) => show(entry, event)}
                    >
                      {openButton}
                      <button
                        type="button"
                        aria-label={`Favorite ${name}`}
                        aria-description={subtitle || undefined}
                        aria-pressed={card.favorite}
                        title={
                          card.favorite
                            ? "Remove from favorites"
                            : "Add to favorites"
                        }
                        disabled={busy}
                        onClick={favorite}
                      >
                        <Star aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        aria-label={`Manage ${name}`}
                        aria-description={subtitle || undefined}
                        aria-haspopup="menu"
                        aria-expanded={menu?.entry.path === path}
                        title="Manage collection"
                        disabled={busy}
                        onClick={(event) => show(entry, event)}
                      >
                        <Ellipsis aria-hidden="true" />
                      </button>
                      {revealError?.path === path && (
                        <span role="alert">{revealError.message}</span>
                      )}
                    </li>
                  );
                })}
              </ul>
            </FileGroup>
          );
        })}
      </div>
      {menu && selected && (
        <Menu
          name="Manage collection"
          placement={{
            point: menu.point,
            submenu: menu.submenu ?? null,
            onSubmenu: (submenu) => setMenu({ ...menu, submenu }),
          }}
          entries={[
            {
              name: "Open in new tab",
              disabled: busy,
              run: () => inspect(selected.path),
            },
            {
              name: navigator.platform.startsWith("Win")
                ? "Show in Explorer"
                : "Show in file manager",
              disabled: busy,
              run: async () => {
                try {
                  await ask({ type: "RevealDatabase", path: selected.path });
                } catch (error) {
                  setRevealError({
                    path: selected.path,
                    message: errorText(error),
                  });
                }
              },
            },
            {
              name: "Use as",
              entries: roles.map(([role, name]) => ({
                name,
                checked: selectedCard.role === role,
                disabled: busy,
                run: () => save(selected.path, { ...selectedCard, role }),
              })),
            },
            {
              name: "Tags",
              entries: [
                ...tags.map(({ name, collections }) => {
                  const assigned = collections.includes(selected.path);
                  return {
                    name,
                    checked: assigned,
                    disabled: busy,
                    run: () =>
                      editTags({
                        Assign: {
                          name,
                          path: selected.path,
                          assigned: !assigned,
                        },
                      }),
                  };
                }),
                ...(tags.length > 0 ? [{ separator: "new tag" }] : []),
                {
                  name: "New tag…",
                  disabled: busy,
                  run: () => setEdit({ kind: "Tag", entry: selected }),
                },
              ],
            },
            ...(tags.length > 0
              ? [
                  {
                    name: "Show in My games",
                    entries: tags.map(({ name, showInMyGames }) => ({
                      name,
                      checked: showInMyGames,
                      disabled: busy,
                      run: () =>
                        editTags({ Show: { name, shown: !showInMyGames } }),
                    })),
                  },
                ]
              : []),
            {
              name: "Rename in Files…",
              disabled: busy,
              run: () => setEdit({ kind: "Rename", entry: selected }),
            },
            { separator: "files" },
            {
              name: "Make a copy…",
              note: "A second database in Files to work on",
              disabled: busy,
              run: () => compose([selected.path], `${selectedName} copy`),
            },
            {
              name: "Merge into a new collection…",
              disabled: busy || entries.length < 2,
              run: () => {
                setHasSources(false);
                setEdit({ kind: "Merge", entry: selected });
              },
            },
            {
              name: "Save backup…",
              note: "A dated file to keep safe, not listed in Files",
              disabled: busy,
              run: () =>
                compose(
                  [selected.path],
                  `${selectedName} backup ${isoDay(new Date())}`,
                  true,
                ),
            },
            { separator: "remove" },
            {
              name: "Remove from Files",
              disabled: busy,
              run: () => remove(selected.path),
            },
          ]}
          onClose={() => {
            setMenu(undefined);
            const trigger = menu.trigger;
            if (trigger instanceof HTMLButtonElement) trigger.focus();
            else trigger.querySelector("button")?.focus();
          }}
        />
      )}
      {edit && (
        <dialog
          data-block-file-drop=""
          className={filesConfirmation}
          aria-labelledby="library-action"
          ref={(element) => {
            if (element && !element.open) element.showModal();
          }}
          onClose={() => setEdit(undefined)}
        >
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const form = new FormData(event.currentTarget);
              const path = edit.entry.path;
              if (edit.kind === "Rename")
                save(path, {
                  ...(cards[path] ?? blankCard),
                  title: String(form.get("title") ?? ""),
                });
              else if (edit.kind === "Tag")
                editTags({
                  Create: {
                    name: String(form.get("tag") ?? ""),
                    showInMyGames: form.has("shown"),
                    collections: [path],
                  },
                });
              else if (hasSources)
                compose([path, ...form.getAll("sources").map(String)]);
              setEdit(undefined);
            }}
          >
            <h2 id="library-action" className={filesTitle}>
              {editTitles[edit.kind]}
            </h2>
            <p className={filesPathText}>{edit.entry.path}</p>
            {edit.kind === "Tag" ? (
              <>
                <input
                  aria-label="Tag name"
                  className={pageName}
                  name="tag"
                  placeholder="My Blitz Games"
                  required
                  maxLength={64}
                />
                <label className={pageShown}>
                  <input type="checkbox" name="shown" />
                  Show in My games
                </label>
                <p className={filesLine}>
                  The tag is saved in this profile. The database file stays
                  unchanged.
                </p>
              </>
            ) : edit.kind === "Rename" ? (
              <>
                <input
                  aria-label="Display name"
                  className={pageName}
                  name="title"
                  placeholder={edit.entry.name}
                  defaultValue={
                    cards[edit.entry.path]?.title || edit.entry.name
                  }
                  maxLength={120}
                />
                <p className={filesLine}>
                  Clear the name to use the file name. The file stays in place.
                </p>
              </>
            ) : (
              <>
                <p>
                  Append games from these collections in the order shown.
                  Duplicate games are kept. Originals stay unchanged.
                </p>
                <fieldset
                  className={pageChoices}
                  onChange={(event) =>
                    setHasSources(
                      !!event.currentTarget.querySelector("input:checked"),
                    )
                  }
                >
                  <legend>Include</legend>
                  {entries
                    .filter(({ path }) => path !== edit.entry.path)
                    .map(({ path, name }) => (
                      <label key={path}>
                        <input type="checkbox" name="sources" value={path} />
                        <span>
                          {cards[path]?.title || name}
                          <small>{path}</small>
                        </span>
                      </label>
                    ))}
                </fieldset>
              </>
            )}
            <div className={filesConfirmationActions}>
              <button
                className={filesButton}
                type="button"
                onClick={() => setEdit(undefined)}
              >
                Cancel
              </button>
              <button
                className={`${filesButton} mainButton`}
                type="submit"
                disabled={edit.kind === "Merge" && !hasSources}
              >
                {editActions[edit.kind]}
              </button>
            </div>
          </form>
        </dialog>
      )}
    </section>
  );
}
