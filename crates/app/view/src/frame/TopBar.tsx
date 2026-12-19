import {
  ChessPawn,
  Database,
  FileText,
  Folder,
  PanelLeft,
  Pin,
  Plus,
  X,
} from "lucide-react";
import {
  type MouseEvent,
  type PointerEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  activePair,
  apply,
  type Change,
  focusOf,
  type Pair,
  pairOf,
  type Shown,
  sameTab,
  stripOf,
  type TabKey,
  tabName,
} from "../board/tabs";
import { IconButton } from "../controls/IconButton";
import { Menu, type MenuAction, type MenuPoint } from "../controls/Menu";
import { pageEntry } from "./IconBar";
import styles from "./TopBar.module.css";
import { useTabDrag } from "./tabDrag";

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
  keepButton,
  answers,
  tabLabel,
  leftHalf,
  rightHalf,
  inView,
} = styles;

const question = "Close without saving?";

/** The tab in the strip and the side of it that a dragged tab would take. */
export type DropTarget = { beside?: TabKey; side: 0 | 1 };

type Props = {
  shown: Shown;
  iconBarOpen: boolean;
  onToggleIconBar: () => void;
  splitAction: MenuAction;
  dropTarget: DropTarget | undefined;
  change: (change: Change) => void;
  onClose: (key: TabKey) => void;
  onDragTab: (key: TabKey, event: PointerEvent) => void;
  onDropTab: (key: TabKey, event: PointerEvent) => void;
  onCancelDrag: () => void;
  onOpenTab: () => void;
  onBeforeTabPress: () => void;
  onCloseWithoutSaving: (tab: number) => void;
  onKeepTab: () => void;
};

export function TopBar({
  shown,
  iconBarOpen,
  onToggleIconBar,
  splitAction,
  dropTarget,
  change,
  onClose,
  onDragTab,
  onDropTab,
  onCancelDrag,
  onOpenTab,
  onBeforeTabPress,
  onCloseWithoutSaving,
  onKeepTab,
}: Props) {
  const { asksToClose, preview } = shown;
  const focus = focusOf(shown);
  const pairInView = activePair(shown);
  const questionId = useId();
  const selected = useRef<HTMLDivElement>(null);
  const marked: TabKey | undefined =
    asksToClose === undefined ? focus : { board: asksToClose };
  useLayoutEffect(() => {
    selected.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [
    shown.shownTab,
    shown.documentPath,
    shown.shownPage,
    shown.page,
    shown.pairs,
    asksToClose,
  ]);
  const [menu, setMenu] = useState<{
    key: TabKey;
    point: MenuPoint;
    trigger: HTMLElement;
  }>();
  const drag = useTabDrag(onDragTab, onDropTab, onCancelDrag);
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
      ...drag(key),
      onMouseDown(event: MouseEvent) {
        if (event.button === 1) event.preventDefault();
      },
      onAuxClick(event: MouseEvent) {
        if (event.button !== 1) return;
        event.preventDefault();
        onClose(key);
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
    };
  }
  const halves = stripOf(shown).flatMap(
    (entry): { key: TabKey; half?: "left" | "right"; pair?: Pair }[] =>
      "left" in entry
        ? [
            { key: entry.left, half: "left", pair: entry },
            { key: entry.right, half: "right", pair: entry },
          ]
        : [{ key: entry }],
  );
  const tabsInStrip = halves.map(({ key, half, pair }, place) => {
    const asks = "board" in key && key.board === asksToClose;
    /** One tab of the strip. A pair is two of them without a gap. */
    const frame = (id: string, content: ReactNode) => (
      <div
        key={id}
        className={[
          closableTab,
          half === "left" && leftHalf,
          half === "right" && rightHalf,
          pair && pair === pairInView && inView,
          asks && asking,
        ]
          .filter(Boolean)
          .join(" ")}
        data-strip-tab={place}
        data-half={half}
        data-drop={
          dropTarget && sameTab(dropTarget.beside, key)
            ? dropTarget.side === 0
              ? "left"
              : "right"
            : undefined
        }
        onPointerDownCapture={"board" in key ? onBeforeTabPress : undefined}
        ref={sameTab(key, marked) ? selected : undefined}
      >
        {content}
      </div>
    );
    const common = {
      type: "button",
      role: "tab",
      className: tabButton,
      "aria-selected": sameTab(key, focus),
      "aria-description":
        half &&
        (half === "left"
          ? "Left half of a split view"
          : "Right half of a split view"),
    } as const;
    const close = (title: string) => (
      <button
        type="button"
        className={closeButton}
        aria-label={`Close ${title}`}
        onClick={() => onClose(key)}
      >
        <X />
      </button>
    );
    if ("page" in key) {
      const tab = shown.pages?.find(({ id }) => id === key.page);
      if (!tab) return null;
      const { name: title, icon: Icon } = pageEntry(tab.page);
      const replaceable = tab.id === preview;
      const keep = () => change({ type: "keepPage", id: tab.id });
      return frame(
        `page ${tab.id}`,
        <>
          <button
            {...common}
            aria-label={title}
            title={replaceable ? `${title} · Preview` : title}
            data-preview={replaceable ? "" : undefined}
            {...gestures(key)}
            onClick={() => change({ type: "showPageTab", id: tab.id })}
            onDoubleClick={replaceable ? keep : undefined}
          >
            <Icon aria-hidden="true" />
            <span className={tabLabel}>{title}</span>
          </button>
          {replaceable && (
            <button
              type="button"
              className={keepButton}
              aria-label={`Keep ${title}`}
              title="Keep this tab"
              onClick={keep}
            >
              <Pin />
            </button>
          )}
          {close(title)}
        </>,
      );
    }
    if ("document" in key) {
      const document = shown.documents?.find(
        ({ path }) => path === key.document,
      );
      if (!document) return null;
      const Icon = document.page === "Databases" ? Database : FileText;
      return frame(
        `document ${document.path}`,
        <>
          <button
            {...common}
            title={document.path}
            {...gestures(key)}
            onClick={() => change({ type: "openDocument", document })}
          >
            <Icon aria-hidden="true" />
            <span className={tabLabel}>{document.title}</span>
          </button>
          {close(document.title)}
        </>,
      );
    }
    const tab = shown.tabs.find(({ game }) => game === key.board);
    if (!tab) return null;
    const title = tabName(tab.picture);
    const { unsaved } = tab.picture;
    return frame(
      `board ${tab.game}`,
      <>
        <button
          {...common}
          data-board-tab=""
          aria-label={unsaved ? `${title}, not saved` : undefined}
          title={halves.length > 1 ? `${title} · Drag to either side` : title}
          {...(!asks && gestures(key))}
          onClick={() => change({ type: "showTab", game: tab.game })}
        >
          <ChessPawn aria-hidden="true" />
          {unsaved && <span className={dot} />}
          {asks ? (
            <span id={questionId}>{question}</span>
          ) : (
            <span className={tabLabel}>{title}</span>
          )}
        </button>
        {asks ? (
          <div className={answers}>
            <button
              type="button"
              aria-describedby={questionId}
              onClick={() => onCloseWithoutSaving(tab.game)}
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
          close(title)
        )}
      </>,
    );
  });
  const places = (key: TabKey, side: 0 | 1): MenuAction => {
    const placed = { type: "placeTab", key, side } as const;
    return {
      name: side === 0 ? "Place on left" : "Place on right",
      disabled: apply(shown, placed) === shown,
      run: () => change(placed),
    };
  };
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
          {!focus && (
            <div
              className={closableTab}
              data-strip-tab="start"
              ref={asksToClose === undefined ? selected : undefined}
            >
              <button
                type="button"
                role="tab"
                className={tabButton}
                aria-selected="true"
                aria-label="Files"
                title="Files"
              >
                <Folder aria-hidden="true" />
                <span className={tabLabel}>Files</span>
              </button>
            </div>
          )}
          {tabsInStrip}
        </div>
        <IconButton name="New board" icon={Plus} onClick={onOpenTab} />
      </div>
      {menu && (
        <Menu
          name="Tab actions"
          placement={{ point: menu.point }}
          entries={[
            places(menu.key, 0),
            places(menu.key, 1),
            ...(pairOf(shown, menu.key)
              ? [
                  {
                    name: "Swap sides",
                    disabled: false,
                    run: () => change({ type: "swapSides", key: menu.key }),
                  },
                  {
                    name: "Single view",
                    disabled: false,
                    run: () => change({ type: "separate", key: menu.key }),
                  },
                ]
              : sameTab(menu.key, focus)
                ? [splitAction]
                : []),
            ...("page" in menu.key && menu.key.page === preview
              ? [
                  {
                    name: "Keep tab",
                    disabled: false,
                    run: () => change({ type: "keepPage", id: preview }),
                  },
                ]
              : []),
            { separator: "close" },
            {
              name: "Close tab",
              ...(sameTab(menu.key, focus) && { shortcut: "Ctrl+W" }),
              disabled: false,
              run: () => onClose(menu.key),
            },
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
