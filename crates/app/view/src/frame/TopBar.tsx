import {
  Database,
  FileText,
  type LucideIcon,
  PanelLeft,
  Plus,
  X,
} from "lucide-react";
import {
  type MouseEvent,
  type PointerEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  type DocumentTab,
  type Shown,
  sectionKey,
  type TabKey,
} from "../board/tabs";
import type { PageName } from "../components/list";
import { IconButton } from "../controls/IconButton";
import { Menu, type MenuAction, type MenuPoint } from "../controls/Menu";
import styles from "./TopBar.module.css";

const {
  topBar,
  leftPart,
  collapsed,
  name,
  tabStrip,
  tabList,
  closableTab,
  asking,
  tabButton,
  dot,
  closeButton,
  answers,
  badge,
  tabLabel,
  sectionTab,
} = styles;

const question = "Close without saving?";

type Props = {
  section: { page: PageName; name: string; icon: LucideIcon } | undefined;
  onShowSection: (page: PageName) => void;
  documents: readonly DocumentTab[];
  selectedDocument: string | undefined;
  onShowDocument: (document: DocumentTab) => void;
  onCloseDocument: (path: string) => void;
  iconBarOpen: boolean;
  onToggleIconBar: () => void;
  tabs: readonly { game: number; name: string; unsaved: boolean }[];
  shownTab: number | undefined;
  split: Shown["split"];
  splitAction: MenuAction;
  onDragTab: (key: TabKey, event: PointerEvent) => void;
  onDropTab: (key: TabKey, event: PointerEvent) => void;
  onPlaceTab: (key: TabKey, side: 0 | 1) => void;
  onCancelDrag: () => void;
  /** The tab that asks whether to close it with the changes of its game. */
  asksToClose: number | undefined;
  onOpenTab: () => void;
  onShowTab: (tab: number) => void;
  onBeforeTabPress: () => void;
  onCloseTab: (tab: number) => void;
  onCloseWithoutSaving: (tab: number) => void;
  onKeepTab: () => void;
};

export function TopBar({
  section,
  onShowSection,
  documents,
  selectedDocument,
  onShowDocument,
  onCloseDocument,
  iconBarOpen,
  onToggleIconBar,
  tabs,
  shownTab,
  split,
  splitAction,
  onDragTab,
  onDropTab,
  onPlaceTab,
  onCancelDrag,
  asksToClose,
  onOpenTab,
  onShowTab,
  onBeforeTabPress,
  onCloseTab,
  onCloseWithoutSaving,
  onKeepTab,
}: Props) {
  const sectionSelected =
    shownTab === undefined && selectedDocument === undefined;
  const questionId = useId();
  const selected = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    selected.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [shownTab, asksToClose, selectedDocument, section?.page]);
  const [menu, setMenu] = useState<{
    key: TabKey;
    point: MenuPoint;
    trigger: HTMLElement;
  }>();
  const current =
    shownTab ?? selectedDocument ?? (section ? sectionKey : undefined);
  const canSplit = !splitAction.disabled;
  const dragged = useRef(false);
  const dragging = useRef<{ element: Element; id: number } | undefined>(
    undefined,
  );
  useLayoutEffect(() => {
    function cancel(event: KeyboardEvent) {
      if (event.key !== "Escape" || !dragging.current) return;
      event.preventDefault();
      const { element, id } = dragging.current;
      dragged.current = true;
      if (element.hasPointerCapture(id)) element.releasePointerCapture(id);
      dragging.current = undefined;
      onCancelDrag();
    }
    window.addEventListener("keydown", cancel, true);
    return () => window.removeEventListener("keydown", cancel, true);
  }, [onCancelDrag]);
  function close(key: TabKey) {
    if (typeof key === "number") onCloseTab(key);
    else if (typeof key === "string") onCloseDocument(key);
  }
  function gestures(key: TabKey) {
    function openMenu(trigger: HTMLElement, point?: MenuPoint) {
      const bounds = trigger.getBoundingClientRect();
      setMenu({
        key,
        trigger,
        point: point ?? { x: bounds.left, y: bounds.bottom },
      });
    }
    return {
      onClickCapture(event: MouseEvent) {
        // Pointer capture sends the click back to the tab even after an outside drop.
        if (dragged.current && event.detail) event.stopPropagation();
      },
      onMouseDown(event: MouseEvent) {
        if (event.button === 1) event.preventDefault();
      },
      onAuxClick(event: MouseEvent) {
        if (event.button !== 1) return;
        event.preventDefault();
        close(key);
      },
      onKeyDown(event: ReactKeyboardEvent<HTMLElement>) {
        if (
          event.key !== "ContextMenu" &&
          !(event.shiftKey && event.key === "F10")
        )
          return;
        // WebKitGTK can send the keyboard contextmenu to the element under the pointer.
        event.preventDefault();
        if (!event.repeat) openMenu(event.currentTarget);
      },
      onContextMenu(event: MouseEvent<HTMLElement>) {
        event.preventDefault();
        openMenu(
          event.currentTarget,
          event.clientX ? { x: event.clientX, y: event.clientY } : undefined,
        );
      },
      onPointerDown(event: PointerEvent) {
        dragged.current = false;
        if (!canSplit || event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        dragging.current = {
          element: event.currentTarget,
          id: event.pointerId,
        };
      },
      onPointerMove(event: PointerEvent) {
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
        if (
          !event.currentTarget.contains(
            document.elementFromPoint(event.clientX, event.clientY),
          )
        )
          dragged.current = true;
        onDragTab(key, event);
      },
      onPointerUp(event: PointerEvent) {
        if (event.currentTarget.hasPointerCapture(event.pointerId))
          onDropTab(key, event);
      },
      onLostPointerCapture() {
        dragging.current = undefined;
        onCancelDrag();
      },
    };
  }
  return (
    <header className={topBar}>
      <div className={iconBarOpen ? leftPart : `${leftPart} ${collapsed}`}>
        <IconButton
          name={iconBarOpen ? "Collapse the icon bar" : "Open the icon bar"}
          icon={PanelLeft}
          onClick={onToggleIconBar}
        />
        {iconBarOpen && <span className={name}>zobrist</span>}
      </div>
      <div className={tabStrip}>
        <div className={tabList} role="tablist" aria-label="Open tabs">
          {section && (
            <div
              className={sectionTab}
              ref={sectionSelected && !asksToClose ? selected : undefined}
            >
              <button
                type="button"
                className={tabButton}
                role="tab"
                aria-selected={sectionSelected}
                aria-label={section.name}
                title={section.name}
                {...gestures(sectionKey)}
                onClick={() => onShowSection(section.page)}
              >
                {split?.some((key) => key === sectionKey) && (
                  <span className={badge} aria-hidden="true">
                    {split[0] === sectionKey ? "A" : "B"}
                  </span>
                )}
                <section.icon aria-hidden="true" />
              </button>
            </div>
          )}
          {documents.map((document) => {
            const Icon = document.page === "Databases" ? Database : FileText;
            const active = document.path === selectedDocument;
            return (
              <div
                key={document.path}
                className={closableTab}
                ref={active && !asksToClose ? selected : undefined}
              >
                <button
                  type="button"
                  role="tab"
                  className={tabButton}
                  title={document.path}
                  aria-selected={active}
                  onClick={() => onShowDocument(document)}
                  {...gestures(document.path)}
                >
                  {split?.some((key) => key === document.path) && (
                    <span className={badge} aria-hidden="true">
                      {split[0] === document.path ? "A" : "B"}
                    </span>
                  )}
                  <Icon aria-hidden="true" />
                  <span className={tabLabel}>{document.title}</span>
                </button>
                <button
                  className={closeButton}
                  type="button"
                  aria-label={`Close ${document.title}`}
                  onClick={() => onCloseDocument(document.path)}
                >
                  <X />
                </button>
              </div>
            );
          })}
          {tabs.map(({ game, name: tabName, unsaved }) => {
            const asks = game === asksToClose;
            const half =
              split?.[0] === game ? "A" : split?.[1] === game ? "B" : undefined;
            return (
              <div
                key={game}
                onPointerDownCapture={onBeforeTabPress}
                ref={game === (asksToClose ?? shownTab) ? selected : undefined}
                className={asks ? `${closableTab} ${asking}` : closableTab}
              >
                <button
                  type="button"
                  role="tab"
                  data-board-tab=""
                  className={tabButton}
                  aria-selected={game === shownTab}
                  aria-label={unsaved ? `${tabName}, not saved` : undefined}
                  title={
                    canSplit ? `${tabName} · Drag to either side` : tabName
                  }
                  {...(!asks && gestures(game))}
                  onClick={() => onShowTab(game)}
                >
                  {half && !asks && (
                    <span className={badge} aria-hidden="true">
                      {half}
                    </span>
                  )}
                  {unsaved && <span className={dot} />}
                  {asks ? (
                    <span id={questionId}>{question}</span>
                  ) : (
                    <span className={tabLabel}>{tabName}</span>
                  )}
                </button>
                {asks ? (
                  <div className={answers}>
                    <button
                      type="button"
                      aria-describedby={questionId}
                      onClick={() => onCloseWithoutSaving(game)}
                    >
                      Close
                    </button>
                    <button
                      type="button"
                      aria-describedby={questionId}
                      onClick={onKeepTab}
                    >
                      Keep
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    className={closeButton}
                    aria-label={`Close ${tabName}`}
                    onClick={() => onCloseTab(game)}
                  >
                    <X />
                  </button>
                )}
              </div>
            );
          })}
        </div>
        <IconButton name="New board" icon={Plus} onClick={onOpenTab} />
      </div>
      {menu && (
        <Menu
          name="Tab actions"
          placement={{ point: menu.point }}
          entries={[
            {
              name: "Place on left",
              disabled: !canSplit,
              run: () => onPlaceTab(menu.key, 0),
            },
            {
              name: "Place on right",
              disabled: !canSplit,
              run: () => onPlaceTab(menu.key, 1),
            },
            ...(menu.key === current ? [splitAction] : []),
            ...(menu.key === sectionKey
              ? []
              : [
                  { separator: "close" },
                  {
                    name: "Close tab",
                    ...(menu.key === current && { shortcut: "Ctrl+W" }),
                    disabled: false,
                    run: () => close(menu.key),
                  },
                ]),
          ]}
          onClose={(reason) => {
            if (reason === "dismiss") menu.trigger.focus();
            setMenu(undefined);
          }}
        />
      )}
    </header>
  );
}
