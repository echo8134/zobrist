import {
  BookOpen,
  Folder,
  type LucideIcon,
  Puzzle,
  Settings,
  UserRoundCheck,
} from "lucide-react";
import { components, type PageName } from "../components/list";
import styles from "./IconBar.module.css";

const { iconBar, collapsed, group, entry, name } = styles;

function label(page: PageName) {
  return page === "Home" ? "Files" : page;
}

const pages: readonly { page: PageName; icon: LucideIcon }[] = [
  { page: "Home", icon: Folder },
  ...components.flatMap((entry) =>
    "page" in entry && entry.name !== "Databases" && entry.name !== "Files"
      ? [{ page: entry.name, icon: entry.page.icon }]
      : [],
  ),
  { page: "Opening repertoire", icon: BookOpen },
  { page: "My games", icon: UserRoundCheck },
  { page: "Tactics", icon: Puzzle },
  { page: "Settings", icon: Settings },
];
export function sectionEntry(section: PageName | undefined) {
  const entry = pages.find(({ page }) => page === section);
  return entry && { ...entry, name: label(entry.page) };
}

/** The pages whose entries stand at the bottom of the icon bar. */
const lowerGroup: ReadonlySet<PageName> = new Set(["User", "Settings"]);

type Props = {
  open: boolean;
  currentPage: PageName | undefined;
  onChoose: (page: PageName) => void;
};

export function IconBar({ open, currentPage, onChoose }: Props) {
  const entries = (lower: boolean) => (
    <div className={group}>
      {pages
        .filter(({ page }) => lowerGroup.has(page) === lower)
        .map(({ page, icon: Icon }) => (
          <button
            key={page}
            type="button"
            className={entry}
            aria-label={label(page)}
            title={open ? undefined : label(page)}
            aria-current={
              page ===
              (currentPage === "Databases" || currentPage === "Files"
                ? "Home"
                : currentPage)
                ? "page"
                : undefined
            }
            onClick={() => onChoose(page)}
          >
            <Icon />
            <span className={name}>{label(page)}</span>
          </button>
        ))}
    </div>
  );
  return (
    <nav
      aria-label="Pages"
      className={open ? iconBar : `${iconBar} ${collapsed}`}
    >
      {entries(false)}
      {entries(true)}
    </nav>
  );
}
