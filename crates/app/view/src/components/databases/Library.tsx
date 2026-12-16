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
import files from "../../controls/CollectionPage.module.css";
import { Menu, type MenuPoint } from "../../controls/Menu";
import type { CollectionCard } from "../../generated/CollectionCard";
import type { CollectionRole } from "../../generated/CollectionRole";
import type { DatabaseEntry } from "../../generated/DatabaseEntry";
import page from "./Library.module.css";

export const blankCard: CollectionCard = {
  title: "",
  role: "General",
  favorite: false,
  searches: [],
};
export type Cards = Record<string, CollectionCard>;

const {
  library: pageLibrary,
  heading: pageHeading,
  groups: pageGroups,
  open: pageOpen,
  name: pageName,
  choices: pageChoices,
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
  ["WhiteRepertoire", "White repertoire", ChessKnight],
  ["BlackRepertoire", "Black repertoire", ChessKnight],
  ["Training", "Training", GraduationCap],
  ["Reference", "Reference", BookOpen],
  ["Correspondence", "Correspondence", Mail],
  ["General", "General", Database],
] as const satisfies readonly [CollectionRole, string, LucideIcon][];

type Props = {
  search: string;
  entries: DatabaseEntry[];
  cards: Cards;
  busy: boolean;
  inspect: (path: string, background?: boolean) => void;
  save: (path: string, card: CollectionCard) => void;
  remove: (path: string) => void;
  compose: (paths: string[], backup?: boolean) => void;
};
type Active = {
  entry: DatabaseEntry;
  point: MenuPoint;
  submenu?: string | null;
  trigger: HTMLElement;
};
type Edit = { entry: DatabaseEntry; kind: "Rename" | "Merge" };

export function Library({
  search,
  entries,
  cards,
  busy,
  inspect,
  save,
  remove,
  compose,
}: Props) {
  const [menu, setMenu] = useState<Active>();
  const [edit, setEdit] = useState<Edit>();
  const [hasSources, setHasSources] = useState(false);
  const needle = search.toLocaleLowerCase().trim();
  const names = new Map<string, number>();
  const groups = new Map<string, DatabaseEntry[]>();
  for (const entry of entries) {
    const card = cards[entry.path] ?? blankCard;
    const name = card.title || entry.name;
    names.set(name, (names.get(name) ?? 0) + 1);
    const label = roles.find(([role]) => role === card.role)?.[1];
    if (
      ![name, entry.path, label].some((value) =>
        value?.toLocaleLowerCase().includes(needle),
      )
    )
      continue;
    const key = card.favorite ? "Favorites" : card.role;
    const group = groups.get(key) ?? [];
    group.push(entry);
    groups.set(key, group);
  }
  function show(entry: DatabaseEntry, event: MouseEvent<HTMLElement>) {
    event.preventDefault();
    if (busy) return;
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
  return (
    <section className={pageLibrary} aria-label="Collections">
      <div className={pageHeading}>
        <h2>
          Databases <span>{entries.length}</span>
        </h2>
      </div>
      {!groups.size && (
        <p className={filesLine}>No collections match this search.</p>
      )}
      <div className={pageGroups}>
        {([["Favorites", "Favorites", Star], ...roles] as const).map(
          ([key, label]) => {
            const group = groups.get(key);
            if (!group) return null;
            return (
              <section key={key} aria-label={label}>
                <h3>
                  {label} <span>{group.length}</span>
                </h3>
                <ul>
                  {group.map((entry) => {
                    const { path } = entry;
                    const card = cards[path] ?? blankCard;
                    const name = card.title || entry.name;
                    const [, role, Icon] =
                      roles.find(([value]) => value === card.role) ?? roles[6];
                    const subtitle =
                      (names.get(name) ?? 0) > 1
                        ? path
                        : card.favorite
                          ? role
                          : "";
                    const favorite = () =>
                      save(path, { ...card, favorite: !card.favorite });
                    return (
                      <li
                        key={path}
                        onContextMenu={(event) => show(entry, event)}
                      >
                        <button
                          type="button"
                          className={pageOpen}
                          aria-label={name}
                          title={path}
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
                            {name}
                            {subtitle && <small>{subtitle}</small>}
                          </span>
                        </button>
                        <button
                          type="button"
                          aria-label={`Favorite ${name}`}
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
                          aria-haspopup="menu"
                          aria-expanded={menu?.entry.path === path}
                          title="Manage collection"
                          disabled={busy}
                          onClick={(event) => show(entry, event)}
                        >
                          <Ellipsis aria-hidden="true" />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </section>
            );
          },
        )}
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
              name: "Use as",
              entries: roles.map(([role, name]) => ({
                name,
                checked: selectedCard.role === role,
                disabled: busy,
                run: () => save(selected.path, { ...selectedCard, role }),
              })),
            },
            {
              name: "Rename in Files…",
              disabled: busy,
              run: () => setEdit({ kind: "Rename", entry: selected }),
            },
            { separator: "files" },
            {
              name: "Make a copy…",
              disabled: busy,
              run: () => compose([selected.path]),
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
              disabled: busy,
              run: () => compose([selected.path], true),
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
            menu.trigger.closest("li")?.querySelector("button")?.focus();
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
              else if (hasSources)
                compose([path, ...form.getAll("sources").map(String)]);
              setEdit(undefined);
            }}
          >
            <h2 id="library-action" className={filesTitle}>
              {edit.kind === "Rename"
                ? "Rename in Files"
                : "Merge into a new collection"}
            </h2>
            <p className={filesPathText}>{edit.entry.path}</p>
            {edit.kind === "Rename" ? (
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
                className={filesButton}
                type="submit"
                disabled={edit.kind === "Merge" && !hasSources}
              >
                {edit.kind === "Merge" ? "Choose destination…" : "Save"}
              </button>
            </div>
          </form>
        </dialog>
      )}
    </section>
  );
}
