import {
  activePair,
  type Change,
  focusOf,
  type Shown,
  type TabKey,
} from "../board/tabs";
import type { PageName } from "../components/list";
import type { ActivityEvent } from "../controls/activityEvents";

type Opened = Extract<ActivityEvent, { kind: "opened" }>["page"];

/** Feedback can be sent without a name, so nobody may see who opened it. */
const recordedPages: Partial<Record<PageName, Opened>> = {
  Home: "files",
  Tactics: "tactics",
  User: "user",
  Settings: "settings",
};

/** The page of a tab, and of the start page, which is no tab. */
function pageOf(shown: Shown, key: TabKey | undefined) {
  if (!key) return shown.page;
  if (!("page" in key)) return undefined;
  const tab = shown.pages?.find(({ id }) => id === key.page);
  return tab?.picker ? undefined : tab?.page;
}

/** The changes with which a player asks for a page. Others only show what is left or was there. */
const asks: ReadonlySet<Change["type"]> = new Set([
  "showPage",
  "openPage",
  "showPageTab",
  "choosePage",
  "placePage",
  "placeTab",
  "backInTab",
]);

/** The page that this change opened for the player, by the name that the log has for it. */
export function openedPage(
  change: Change,
  before: Shown,
  after: Shown,
): Opened | undefined {
  if (!asks.has(change.type)) return undefined;
  const page = pageOf(after, focusOf(after));
  const pair = activePair(before);
  const inView = pair ? [pair.left, pair.right] : [focusOf(before)];
  if (!page || inView.some((key) => pageOf(before, key) === page))
    return undefined;
  return recordedPages[page];
}
