import {
  type BoardPlace,
  type Game,
  type GameSequence,
  sameBoardPlace,
} from "../component";
import type { PageName } from "../components/list";
import type { ChangedGameFile } from "../generated/ChangedGameFile";
import type { DatabaseGameTarget } from "../generated/DatabaseGameTarget";
import type { EditableTag } from "../generated/EditableTag";
import type { GameFile } from "../generated/GameFile";
import type { GameFileRefusal } from "../generated/GameFileRefusal";
import type { GamePicture } from "../generated/GamePicture";
import type { NotationMove } from "../generated/NotationMove";
import type { Promotion } from "../generated/Promotion";
import type { Request } from "../generated/Request";
import type { Response } from "../generated/Response";
import type { SaveGameAnswer } from "../generated/SaveGameAnswer";
import type { Side } from "../generated/Side";
import { answersOnTheirWay, ask } from "../ipc";
import type { PositionSetup } from "./positionSetup";

/** The value of a tag of the game, or the empty text when the game has no such tag. */
export function tagValue(picture: GamePicture, name: EditableTag) {
  return picture.tags.find((tag) => tag.name === name)?.value ?? "";
}

/** The names of the two players as soon as the game has both. */
export function tabName(picture: GamePicture) {
  const white = tagValue(picture, "White");
  const black = tagValue(picture, "Black");
  return white !== "" && black !== "" ? `${white} - ${black}` : "New game";
}

/** Why Rust did not save a game. */
export type SaveRefusal = Extract<SaveGameAnswer, { type: "Refusal" }>;

export type PositionPanelState = (
  | { type: "openingSetup" }
  | { type: "setup"; draft: PositionSetup }
  | { type: "paste"; text: string; combined?: boolean; problem?: string }
) & { status?: "pending" | "refused" };

export type RecentGame = {
  documentPath?: string | undefined;
  game: number;
  name: string;
  target: Extract<Request, { type: "OpenGame" | "OpenDatabaseGame" }>;
};

export type Tab = {
  /** Only a board started blank can return to its initial state through Undo. */
  fresh?: boolean;
  pasteDraft?: string;
  game: number;
  picture: GamePicture;
  sequence?: GameSequence | undefined;
  fromDocument?: string | undefined;
  /** Only untouched copies can be replaced while browsing. */
  keepCopy?: boolean;
  bottomSide: Side;
  repertoireHints?: boolean;
  panel?: PositionPanelState | undefined;
  openingProblem?: string | null | undefined;
  gameData: "closed" | "open" | "openToSave";
  /** The last save, when it was refused and the game has not changed since. */
  refusedSave?: SaveRefusal;
  saveWarning?: string | undefined;
};

export type DocumentTab = { path: string; title: string; page: PageName };
/** A page from the icon bar in the strip. Its identity stays while its tab is open. */
export type PageTab = { id: number; page: PageName };
/** A board by its game, a document by its path, or a page by the identity of its tab. */
export type TabKey =
  | { readonly board: number }
  | { readonly document: string }
  | { readonly page: number };
/** Two tabs that share the window. The left one takes `share` percent of the width. */
export type Pair = { left: TabKey; right: TabKey; share: number };

/**
 * One tab has the focus: the shown board, else the shown document, else the shown page tab.
 * Without any of them the window shows Files as the start page, which is no tab.
 */
export type Shown = {
  recentGames?: readonly RecentGame[];
  documents?: readonly DocumentTab[];
  /** The document in view while no board has the focus. */
  documentPath?: string | undefined;
  pages?: readonly PageTab[] | undefined;
  /** The tab that took the initial Files view when another page was placed beside it. */
  startPage?: number | undefined;
  /** The page tab in view while no board and no document has the focus. */
  shownPage?: number | undefined;
  /** The one page tab that the next page from the icon bar takes over. */
  preview?: number | undefined;
  tabs: readonly Tab[];
  page: PageName;
  shownTab: Tab["game"] | undefined;
  /** Previously focused tabs, most recent first, for returning after a page closes. */
  awayFrom?: readonly TabKey[] | undefined;
  /** A tab stands in one pair at most. The pair of the focused tab fills the window. */
  pairs?: readonly Pair[] | undefined;
  /** The tab that asks whether to close it with the changes of its game. */
  asksToClose?: Tab["game"];
};

export type Move = { from: string; to: string; promotion: Promotion | null };

/** The marked squares and the arrows of one place of a game. */
export type Shapes = Pick<GamePicture, "squares" | "arrows">;

export type Change =
  | Extract<Response, { type: "RestoreBoards" }>
  | {
      type: "openTab";
      fresh?: boolean;
      databaseTarget?: DatabaseGameTarget | undefined;
      game: number;
      picture: GamePicture;
      sequence?: GameSequence | undefined;
      source?: object | undefined;
      /** A face can finish opening a game after the player moved to another board. */
      origin?: number;
      background?: boolean;
      replace?: number;
      fromDocument?: string;
      openingProblem?: string | null;
    }
  | ({ type: "deletedGame" } & GameFile)
  | { type: "setPanel"; game: number; panel: PositionPanelState | undefined }
  | { type: "showTab"; game: number }
  | { type: "showPageTab"; id: number }
  /** Pairs the focused tab with a tab of its own, or returns its pair to two single tabs. */
  | { type: "toggleSplit" }
  /** Puts a tab on one side of the window that shows `beside`, or of the window in view. */
  | { type: "placeTab"; key: TabKey; side: 0 | 1; beside?: TabKey }
  /** The same for a page dragged from the icon bar. */
  | { type: "placePage"; page: PageName; side: 0 | 1; beside?: TabKey }
  | { type: "swapSides"; key: TabKey }
  | { type: "separate"; key: TabKey }
  | { type: "resizePair"; key: TabKey; share: number }
  | { type: "turnBoard"; game: number }
  | { type: "toggleRepertoireHints"; game: number }
  | { type: "setGameData"; game: number; gameData: Tab["gameData"] }
  | {
      type: "drawPicture";
      game: number;
      picture: GamePicture;
      positionSet?: boolean;
      saveWarning?: string | undefined;
      from?: BoardPlace | undefined;
    }
  | { type: "drawPlace"; game: number; picture: GamePicture }
  | ({ type: "updateGameFile" } & ChangedGameFile)
  | { type: "refuseSave"; game: number; refusal: SaveRefusal }
  | { type: "askToClose"; game: number }
  | { type: "keepTab" }
  | { type: "closeTab"; game: number }
  | { type: "openDocument"; document: DocumentTab; background?: boolean }
  | { type: "closeDocument"; path: string }
  /** A plain choice in the icon bar. It adds no tab beyond the one preview. */
  | { type: "showPage"; page: PageName }
  /** A page tab of its own that stays, opened behind the tab in view. */
  | { type: "openPage"; page: PageName }
  | { type: "keepPage"; id: number }
  | { type: "closePage"; id: number };

export function sameTab(left: TabKey | undefined, right: TabKey | undefined) {
  if (!left || !right) return false;
  if ("board" in left) return "board" in right && left.board === right.board;
  if ("document" in left)
    return "document" in right && left.document === right.document;
  return "page" in right && left.page === right.page;
}

export function focusOf({
  shownTab,
  documentPath,
  shownPage,
}: Shown): TabKey | undefined {
  if (shownTab !== undefined) return { board: shownTab };
  if (documentPath !== undefined) return { document: documentPath };
  return shownPage === undefined ? undefined : { page: shownPage };
}

export function pairOf(shown: Shown, key: TabKey | undefined) {
  return shown.pairs?.find(
    ({ left, right }) => sameTab(left, key) || sameTab(right, key),
  );
}

export function activePair(shown: Shown) {
  return pairOf(shown, focusOf(shown));
}

function tabKeys({ pages = [], documents = [], tabs }: Shown): TabKey[] {
  return [
    ...pages.map(({ id }) => ({ page: id })),
    ...documents.map(({ path }) => ({ document: path })),
    ...tabs.map(({ game }) => ({ board: game })),
  ];
}

/** Pages, documents and boards in this order. A pair stands where the first of its two tabs would stand alone. */
export function stripOf(shown: Shown): readonly (TabKey | Pair)[] {
  const drawn = new Set<Pair>();
  return tabKeys(shown).flatMap((key): (TabKey | Pair)[] => {
    const pair = pairOf(shown, key);
    if (!pair) return [key];
    if (drawn.has(pair)) return [];
    drawn.add(pair);
    return [pair];
  });
}

/** The tab that Layout pairs with a single tab. It never takes a tab out of another pair. */
export function partnerOf(shown: Shown, key: TabKey): TabKey | undefined {
  const alone = tabKeys(shown).filter((each) => !pairOf(shown, each));
  const place = alone.findIndex((each) => sameTab(each, key));
  if (place < 0) return undefined;
  if (!("board" in key)) {
    const boards = shown.tabs.filter(({ game }) =>
      alone.some((each) => sameTab(each, { board: game })),
    );
    const related = boards.find(({ game, fromDocument }) =>
      "document" in key
        ? fromDocument === key.document
        : sameTab(shown.awayFrom?.[0], { board: game }),
    );
    const board = related ?? boards.at(-1);
    if (board) return { board: board.game };
  }
  return alone[place + 1] ?? alone[place - 1];
}

/** The board of the pair in view that gives its half to a game that opens in front. */
function boardGivingWay(shown: Shown, origin?: number) {
  const pair = activePair(shown);
  const boards = pair
    ? [pair.left, pair.right].flatMap((key) =>
        "board" in key ? [key.board] : [],
      )
    : [];
  return (
    boards.find((game) => game === origin) ??
    boards.find((game) => game === shown.shownTab) ??
    (boards.length === 1 ? boards[0] : undefined)
  );
}

export function tabOrigin(
  shown: Shown,
  change: Extract<Change, { type: "openTab" }>,
) {
  return (
    change.replace ?? change.origin ?? shown.shownTab ?? boardGivingWay(shown)
  );
}

function newTab({ game, picture }: Pick<Tab, "game" | "picture">): Tab {
  return { game, picture, bottomSide: "white", gameData: "closed" };
}

function withChangedTab(
  shown: Shown,
  game: number,
  changed: (tab: Tab) => Tab,
): Shown {
  return {
    ...shown,
    tabs: shown.tabs.map((tab) => (tab.game === game ? changed(tab) : tab)),
  };
}

/** Moves the focus and nothing else. Without a key the start page shows. */
function focusOn(shown: Shown, key: TabKey | undefined): Shown {
  const game = key && "board" in key ? key.board : undefined;
  const left: Shown = {
    ...shown,
    shownTab: game,
    tabs: shown.tabs.map((tab) =>
      tab.game === shown.shownTab &&
      tab.game !== game &&
      tab.gameData !== "closed"
        ? { ...tab, gameData: "closed" }
        : tab,
    ),
  };
  if (key && "board" in key) return { ...left, awayFrom: undefined };
  if (key && "document" in key) {
    const document = shown.documents?.find((d) => d.path === key.document);
    if (!document) return shown;
    return {
      ...left,
      documentPath: document.path,
      shownPage: undefined,
      page: document.page,
      awayFrom: undefined,
    };
  }
  const tab = key && shown.pages?.find(({ id }) => id === key.page);
  if (key && !tab) return shown;
  const before = focusOf(shown);
  return {
    ...left,
    documentPath: undefined,
    shownPage: tab?.id,
    page: tab?.page ?? "Home",
    awayFrom: !tab
      ? undefined
      : [
          ...(before && !sameTab(before, key) ? [before] : []),
          ...(shown.awayFrom ?? []).filter(
            (each) => !sameTab(each, key) && !sameTab(each, before),
          ),
        ],
  };
}

/** The pair of a tab ends and both of its tabs stay open. */
function apart(shown: Shown, key: TabKey): Shown {
  const pairs = shown.pairs?.filter((pair) => pair !== pairOf(shown, key));
  return { ...shown, pairs: pairs?.length ? pairs : undefined };
}

/** A tab that leaves the strip leaves its pair, and the other half stays open on its own. */
function withoutTab(shown: Shown, key: TabKey): Shown {
  return {
    ...apart(shown, key),
    awayFrom: shown.awayFrom?.filter((each) => !sameTab(each, key)),
  };
}

function otherHalf(shown: Shown, key: TabKey) {
  const pair = pairOf(shown, key);
  return pair && (sameTab(pair.left, key) ? pair.right : pair.left);
}

/**
 * Puts `key` on one side of the window that shows `beside` and gives it the focus. In a full
 * pair it takes the place of the tab on that side, which stays open on its own. A preview
 * that becomes a half stays.
 */
function place(shown: Shown, key: TabKey, beside: TabKey, side: 0 | 1): Shown {
  const target = pairOf(shown, beside);
  const stays = target
    ? side === 0
      ? target.right
      : target.left
    : sameTab(key, beside)
      ? undefined
      : beside;
  if (!stays) return shown;
  const other = sameTab(stays, key) ? otherHalf(shown, key) : stays;
  if (!other) return shown;
  const pair = {
    left: side === 0 ? key : other,
    right: side === 0 ? other : key,
    share: target?.share ?? 50,
  };
  if (
    target &&
    sameTab(target.left, pair.left) &&
    sameTab(target.right, pair.right)
  )
    return sameTab(focusOf(shown), key) ? shown : focusOn(shown, key);
  const own = pairOf(shown, key);
  const rest = (shown.pairs ?? []).filter(
    (each) => each !== own || each === target,
  );
  const { preview } = shown;
  const kept =
    preview !== undefined &&
    [key, other].some((half) => sameTab(half, { page: preview }));
  return focusOn(
    {
      ...shown,
      pairs: target
        ? rest.map((each) => (each === target ? pair : each))
        : [...rest, pair],
      preview: kept ? undefined : preview,
    },
    key,
  );
}

/** A tab placed in the window where it stands alone goes beside the tab that Layout would give it. */
function placeInView(
  shown: Shown,
  key: TabKey,
  beside: TabKey,
  side: 0 | 1,
): Shown {
  const alone = sameTab(key, beside) && !pairOf(shown, key);
  const partner = alone ? partnerOf(shown, key) : beside;
  return partner ? place(shown, key, partner, side) : shown;
}

/** A window without a tab shows the start page, so a tab placed beside it makes Files a tab. */
function withTarget(shown: Shown, beside: TabKey | undefined): [Shown, TabKey] {
  const target = beside ?? focusOf(shown);
  if (target) return [shown, target];
  const page = { id: nextPage(shown), page: "Home" } as const;
  return [
    { ...shown, startPage: page.id, pages: [...(shown.pages ?? []), page] },
    { page: page.id },
  ];
}

function nextPage({ pages = [] }: Shown) {
  return Math.max(0, ...pages.map(({ id }) => id)) + 1;
}

function isOpen(shown: Shown, key: TabKey) {
  return tabKeys(shown).some((each) => sameTab(each, key));
}

/** A tab asks only while it is open and its game has changes. */
function withoutQuestionOf(shown: Shown, game: number | undefined): Shown {
  if (shown.asksToClose !== game) {
    return shown;
  }
  const { asksToClose: _, ...rest } = shown;
  return rest;
}

export function apply(shown: Shown, change: Change): Shown {
  if (change.type === "drawPicture" || change.type === "drawPlace") {
    const current = shown.tabs.find((tab) => tab.game === change.game);
    if (
      current &&
      (current.picture.editRevision > change.picture.editRevision ||
        current.picture.revision > change.picture.revision)
    )
      return shown;
  }
  switch (change.type) {
    case "RestoreBoards":
      return {
        tabs: change.boards.map(newTab),
        shownTab: change.selected ?? undefined,
        page: "Home",
      };
    case "deletedGame":
      return {
        ...shown,
        recentGames:
          shown.recentGames?.flatMap((item) => {
            const { target } = item;
            if (
              target.type !== "OpenGame" ||
              (target.path !== change.path &&
                item.documentPath !== change.path) ||
              target.number < change.number
            )
              return [item];
            return target.number === change.number
              ? []
              : [{ ...item, target: { ...target, number: target.number - 1 } }];
          }) ?? [],
      };
    case "openTab": {
      const target = change.picture.file
        ? { type: "OpenGame" as const, ...change.picture.file }
        : change.databaseTarget && {
            type: "OpenDatabaseGame" as const,
            ...change.databaseTarget,
          };
      if (target) {
        const { picture, game } = change;
        const players = ["White", "Black"].map(
          (side) => picture.tags.find((tag) => tag.name === side)?.value || "?",
        );
        const name = players.join(" – ");
        const isSame = (item: RecentGame) =>
          item.target.type === target.type &&
          item.target.path === target.path &&
          item.target.number === target.number;
        // The document can use a picker path while Rust returns the canonical file.
        const documentPath =
          change.fromDocument ?? shown.recentGames?.find(isSame)?.documentPath;
        shown = {
          ...shown,
          recentGames: [
            { game, target, name, documentPath },
            ...(shown.recentGames ?? []).filter((item) => !isSame(item)),
          ].slice(0, 3),
        };
      }
      const origin = shown.tabs.find((tab) => tab.game === change.origin);
      const background =
        change.background ||
        (change.fromDocument !== undefined &&
          (shown.shownTab !== undefined ||
            change.fromDocument !== shown.documentPath)) ||
        (change.origin !== undefined &&
          (change.origin !== shown.shownTab || origin?.gameData !== "closed"));
      const key = { board: change.game };
      // Rust answers a game of a file that is open already with that open game.
      if (shown.tabs.some((tab) => tab.game === change.game))
        return background ? shown : focusOn(shown, key);
      const opened = {
        ...newTab(change),
        ...(change.fresh && { fresh: true }),
        openingProblem: change.openingProblem,
        sequence: change.sequence,
        fromDocument:
          change.fromDocument ??
          (change.sequence && change.sequence.open === origin?.sequence?.open
            ? origin.fromDocument
            : shown.tabs.find((t) => t.game === change.replace)?.fromDocument),
      };
      // The new game stands where the board it replaces stood, also as a half of a pair.
      const gives =
        change.replace ??
        (background ? undefined : boardGivingWay(shown, change.origin));
      const takes = (each: TabKey) =>
        gives !== undefined && sameTab(each, { board: gives }) ? key : each;
      const next: Shown = {
        ...shown,
        tabs:
          change.replace === undefined
            ? [...shown.tabs, opened]
            : shown.tabs.map((tab) =>
                tab.game === change.replace
                  ? {
                      ...opened,
                      bottomSide: tab.bottomSide,
                      ...(tab.repertoireHints && { repertoireHints: true }),
                    }
                  : tab,
              ),
        pairs: shown.pairs?.map((pair) => ({
          ...pair,
          left: takes(pair.left),
          right: takes(pair.right),
        })),
        ...(change.replace !== undefined && {
          awayFrom: shown.awayFrom?.map(takes),
          shownTab:
            shown.shownTab === change.replace ? change.game : shown.shownTab,
        }),
      };
      return background ? next : focusOn(next, key);
    }
    case "setPanel":
      return withChangedTab(shown, change.game, (tab) => ({
        ...tab,
        panel: change.panel,
        ...(tab.panel?.type === "paste" &&
          tab.panel.combined &&
          !change.panel && {
            pasteDraft: tab.panel.status === "pending" ? "" : tab.panel.text,
          }),
      }));
    case "showTab":
      return focusOn(shown, { board: change.game });
    case "showPageTab":
      return focusOn(shown, { page: change.id });
    case "toggleSplit": {
      const focus = focusOf(shown);
      if (!focus) return shown;
      if (pairOf(shown, focus)) return apart(shown, focus);
      const partner = partnerOf(shown, focus);
      if (!partner) return shown;
      const order = tabKeys(shown);
      const first = order.find(
        (key) => sameTab(key, focus) || sameTab(key, partner),
      );
      return place(shown, focus, partner, sameTab(first, focus) ? 0 : 1);
    }
    case "placeTab": {
      if (!isOpen(shown, change.key)) return shown;
      const [prepared, beside] = withTarget(shown, change.beside);
      const put = change.beside ? place : placeInView;
      const next = put(prepared, change.key, beside, change.side);
      return next === prepared ? shown : next;
    }
    case "placePage": {
      const [prepared, beside] = withTarget(shown, change.beside);
      const { pages = [], preview } = prepared;
      const target = pairOf(prepared, beside);
      const inWindow = target ? [target.left, target.right] : [beside];
      const existing =
        pages.find(
          ({ id, page }) =>
            page === change.page &&
            inWindow.some((key) => sameTab(key, { page: id })),
        ) ??
        pages.find(
          ({ id, page }) =>
            page === change.page &&
            (id === preview || !pairOf(prepared, { page: id })),
        );
      const tab = existing ?? { id: nextPage(prepared), page: change.page };
      const put = change.beside ? place : placeInView;
      const next = put(
        existing ? prepared : { ...prepared, pages: [...pages, tab] },
        { page: tab.id },
        beside,
        change.side,
      );
      return next === prepared ? shown : next;
    }
    case "swapSides":
      return {
        ...shown,
        pairs: shown.pairs?.map((pair) =>
          pair === pairOf(shown, change.key)
            ? { left: pair.right, right: pair.left, share: pair.share }
            : pair,
        ),
      };
    case "separate":
      return apart(shown, change.key);
    case "resizePair":
      return {
        ...shown,
        pairs: shown.pairs?.map((pair) =>
          pair === pairOf(shown, change.key)
            ? { ...pair, share: Math.max(25, Math.min(75, change.share)) }
            : pair,
        ),
      };
    case "setGameData":
      return withChangedTab(shown, change.game, (tab) => ({
        ...tab,
        gameData: change.gameData,
      }));
    case "turnBoard":
      return withChangedTab(shown, change.game, (tab) => ({
        ...tab,
        bottomSide: tab.bottomSide === "white" ? "black" : "white",
      }));
    case "toggleRepertoireHints":
      return withChangedTab(shown, change.game, (tab) => ({
        ...tab,
        repertoireHints: !tab.repertoireHints,
      }));
    case "drawPicture":
      if (change.from !== undefined) {
        const tab = shown.tabs.find(({ game }) => game === change.game);
        if (!tab || !sameBoardPlace(tab.picture, change.from)) return shown;
      }
      return withChangedTab(
        change.picture.unsaved ? shown : withoutQuestionOf(shown, change.game),
        change.game,
        ({ refusedSave: _, fresh, ...tab }) => ({
          ...tab,
          ...(tab.sequence && { keepCopy: true }),
          ...(fresh !== undefined &&
            !change.positionSet &&
            !change.picture.file &&
            !change.picture.canSaveCopy && {
              fresh:
                !change.picture.unsaved &&
                !change.picture.canUndo &&
                change.picture.notation.length === 0,
            }),
          picture: change.picture,
          saveWarning: change.saveWarning,
        }),
      );
    case "drawPlace":
      return withChangedTab(shown, change.game, (tab) => ({
        ...tab,
        picture: change.picture,
      }));
    case "updateGameFile":
      return withChangedTab(shown, change.game, (tab) => {
        const { file } = tab.picture;
        if (
          file?.path !== change.previous.path ||
          file.number !== change.previous.number
        )
          return tab;
        return {
          ...tab,
          picture: {
            ...tab.picture,
            file: change.file,
            unsaved:
              change.file === null ? change.unsaved : tab.picture.unsaved,
          },
        };
      });
    case "refuseSave":
      return withChangedTab(shown, change.game, (tab) => ({
        ...tab,
        refusedSave: change.refusal,
        saveWarning: undefined,
      }));
    case "askToClose":
      return { ...shown, asksToClose: change.game };
    case "keepTab":
      return withoutQuestionOf(shown, shown.asksToClose);
    case "closeTab": {
      const key = { board: change.game };
      const place = shown.tabs.findIndex((tab) => tab.game === change.game);
      const remaining = withoutTab(
        {
          ...withoutQuestionOf(shown, change.game),
          tabs: shown.tabs.filter((tab) => tab.game !== change.game),
        },
        key,
      );
      if (shown.shownTab !== change.game) return remaining;
      const source = shown.documents?.find(
        (d) => d.path === shown.tabs[place]?.fromDocument,
      );
      const neighbour = shown.tabs[place + 1] ?? shown.tabs[place - 1];
      const next =
        otherHalf(shown, key) ??
        (source && { document: source.path }) ??
        (neighbour && { board: neighbour.game });
      // Without another board the document or page behind the boards shows again.
      return next
        ? focusOn(remaining, next)
        : { ...remaining, shownTab: undefined };
    }
    case "openDocument": {
      const current = shown.documents ?? [];
      const { document } = change;
      const documents = current.some((d) => d.path === document.path)
        ? current.map((d) => (d.path === document.path ? document : d))
        : [...current, document];
      if (change.background) return { ...shown, documents };
      return focusOn({ ...shown, documents }, { document: document.path });
    }
    case "closeDocument": {
      const key = { document: change.path };
      const remaining = withoutTab(
        {
          ...shown,
          documents: (shown.documents ?? []).filter(
            (d) => d.path !== change.path,
          ),
        },
        key,
      );
      if (shown.documentPath !== change.path) return remaining;
      const preview = shown.pages?.find(
        ({ id }) => id === (shown.preview ?? shown.startPage),
      );
      const behind = {
        ...remaining,
        documentPath: undefined,
        shownPage: preview?.id,
        page: preview?.page ?? "Home",
      };
      const partner = otherHalf(shown, key);
      return shown.shownTab === undefined && partner
        ? focusOn(behind, partner)
        : behind;
    }
    case "showPage": {
      const { pages = [], preview } = shown;
      const focus = focusOf(shown);
      if (!focus && change.page === "Home") return shown;
      const pair = activePair(shown);
      const inView = [focus, pair?.left, pair?.right]
        .map((key) =>
          pages.find(
            ({ id, page }) =>
              page === change.page && sameTab(key, { page: id }),
          ),
        )
        .find((tab) => tab !== undefined);
      const kept = pages.find(
        ({ id, page }) =>
          page === change.page &&
          id !== preview &&
          !pairOf(shown, { page: id }),
      );
      const tab = inView ??
        kept ?? { id: preview ?? nextPage(shown), page: change.page };
      if (tab === inView || tab === kept)
        return focusOn(shown, { page: tab.id });
      return focusOn(
        {
          ...shown,
          pages:
            preview === undefined
              ? [...pages, tab]
              : pages.map((each) => (each.id === preview ? tab : each)),
          preview: tab.id,
          startPage:
            shown.startPage ?? (change.page === "Home" ? tab.id : undefined),
        },
        { page: tab.id },
      );
    }
    case "openPage":
      return {
        ...shown,
        pages: [
          ...(shown.pages ?? []),
          { id: nextPage(shown), page: change.page },
        ],
      };
    case "keepPage":
      return shown.preview === change.id
        ? { ...shown, preview: undefined }
        : shown;
    case "closePage": {
      const key = { page: change.id };
      const pages = shown.pages?.filter(({ id }) => id !== change.id);
      const shows = shown.shownPage === change.id;
      const remaining = withoutTab(
        {
          ...shown,
          pages: pages?.length ? pages : undefined,
          startPage:
            shown.startPage === change.id ? undefined : shown.startPage,
          preview: shown.preview === change.id ? undefined : shown.preview,
          ...(shows && { shownPage: undefined, page: "Home" as const }),
        },
        key,
      );
      return shows && shown.shownTab === undefined
        ? focusOn(
            remaining,
            otherHalf(shown, key) ??
              remaining.awayFrom?.[0] ??
              (remaining.startPage === undefined
                ? undefined
                : { page: remaining.startPage }),
          )
        : remaining;
    }
  }
}

export async function openTab(change: (change: Change) => void) {
  const { game, picture } = await ask({ type: "NewGame" });
  change({ type: "openTab", game, picture, fresh: true });
  return { game, picture };
}

export async function reopenRecent(
  { game, target }: RecentGame,
  origin: number,
  now: (game: number) => Tab | undefined,
  change: (change: Change) => void,
) {
  const existing = now(game);
  const file = existing?.picture.file;
  const matches =
    target.type === "OpenGame"
      ? file?.path === target.path && file.number === target.number
      : existing?.picture.database === target.path;
  const opened = existing && matches ? existing : (await ask(target)).answer;
  if ("type" in opened && opened.type === "Refusal") {
    throw new Error(
      "This game is no longer available. Check the source in Files.",
    );
  }
  change({
    type: "openTab",
    origin,
    game: opened.game,
    picture: opened.picture,
    ...(target.type === "OpenDatabaseGame" && { databaseTarget: target }),
  });
}

export async function applyPosition(
  game: number,
  fen: string,
  now: (game: number) => Tab | undefined,
  change: (change: Change) => void,
) {
  await answersOnTheirWay(game);
  const tab = now(game);
  if (!tab) return false;
  const destination = tab.fresh ? game : (await ask({ type: "NewGame" })).game;
  const { change: answer } = await ask({
    type: "SetStartPosition",
    game: destination,
    fen,
  });
  if (!answer || answer.refused) {
    if (destination !== game)
      await ask({ type: "CloseGame", game: destination });
    return false;
  }
  if (destination === game)
    change({
      type: "drawPicture",
      game,
      picture: answer.picture,
      positionSet: true,
    });
  else
    change({
      type: "openTab",
      origin: game,
      game: destination,
      picture: answer.picture,
    });
  return true;
}

export async function browseGames(
  game: number,
  direction: -1 | 1,
  now: (game: number) => Tab | undefined,
  selected: () => number | undefined,
  change: (change: Change) => void,
  signal?: AbortSignal,
  protectCopy?: () => boolean,
) {
  const sequence = now(game)?.sequence;
  if (!sequence || selected() !== game) return;
  const position = sequence.position + direction;
  if (position < 1 || position > sequence.total) return;
  const opened = await sequence.open(position);
  // Chessground delivers a completed move on the next timer turn.
  await new Promise<void>((resolve) => setTimeout(resolve, 1));
  // An edit can have started while a large database was being read.
  let pending = answersOnTheirWay(game);
  while (pending) {
    await pending;
    pending = answersOnTheirWay(game);
  }
  const tab = now(game);
  if (
    signal?.aborted ||
    selected() !== game ||
    !tab ||
    tab.sequence !== sequence ||
    tab.panel ||
    tab.gameData !== "closed"
  ) {
    await ask({ type: "CloseGame", game: opened.game });
    return;
  }
  const next = {
    game: opened.game,
    picture: opened.picture,
    databaseTarget: opened.databaseTarget,
    sequence: { ...sequence, position },
  };
  if (
    protectCopy?.() ||
    tab.keepCopy ||
    tab.picture.file ||
    tab.picture.canUndo ||
    tab.picture.canRedo
  ) {
    change({ type: "openTab", ...next, origin: game });
  } else {
    change({ type: "openTab", ...next, replace: game });
    await ask({ type: "CloseGame", game });
  }
}

/** The game of a tab, as one render of the board page sees it. */
export function gameOf(
  { game, picture }: Pick<Tab, "game" | "picture">,
  change: (change: Change) => void,
): Game {
  return {
    id: game,
    picture,
    async edit(request) {
      const answer = await ask({
        ...(request.type === "PlayMove" && { revision: picture.revision }),
        ...request,
        game,
      });
      if (answer.picture !== null) {
        change({
          type: request.type === "GoTo" ? "drawPlace" : "drawPicture",
          game,
          picture: answer.picture,
        });
      }
      return answer.picture;
    },
    draw: (drawn, from) =>
      change({ type: "drawPicture", game, picture: drawn, from }),
  };
}

export type NotationTool =
  | "Undo"
  | "Redo"
  | "PromoteVariation"
  | "DeleteVariation"
  | "DeleteRest";

export function toolForKey({
  key,
  ctrlKey,
  shiftKey,
}: Pick<KeyboardEvent, "key" | "ctrlKey" | "shiftKey">):
  | NotationTool
  | undefined {
  const letter = ctrlKey ? key.toLowerCase() : undefined;
  if (letter === "z") {
    return shiftKey ? "Redo" : "Undo";
  }
  return letter === "y" && !shiftKey ? "Redo" : undefined;
}

// A reply can have its own alternative at the same ply. Rust gives each
// of these lines a distinct place, regardless of the parentheses in the PGN.
function alternativeLines(move: NotationMove): NotationMove[][] {
  return move.variations.flatMap((line) => {
    const first = line[0];
    return first ? [line, ...alternativeLines(first)] : [];
  });
}

function lineAtPlace({
  place,
  notation,
}: Pick<GamePicture, "place" | "notation">) {
  let line = notation;
  let next = 0;
  for (const choice of place) {
    const move = line[next];
    if (!move) return;
    if (choice === 0) {
      next++;
    } else {
      const branch = alternativeLines(move).find(
        (candidate) => candidate[0]?.place.at(-1) === choice,
      );
      if (!branch) return;
      line = branch;
      next = 1;
    }
  }
  return { line, next };
}

export function continuations(
  picture: Pick<GamePicture, "place" | "notation">,
) {
  const position = lineAtPlace(picture);
  const move = position?.line[position.next];
  return move
    ? [move, ...alternativeLines(move).flatMap((branch) => branch.slice(0, 1))]
    : [];
}

export function placeToAskFor(
  key: string,
  { place, notation }: Pick<GamePicture, "place" | "notation">,
): number[] | undefined {
  switch (key) {
    case "ArrowLeft":
      return place.slice(0, -1);
    case "ArrowRight":
      return [...place, 0];
    case "Home":
      return [];
    case "End":
      return lineAtPlace({ place, notation })?.line.at(-1)?.place ?? place;
    default:
      return undefined;
  }
}

/**
 * Sends the text of one field of the game data and draws the answer. Tells whether Rust took
 * the text. A text that Rust refused leaves the tag of the picture as it was.
 */
export async function setTag(game: Game, tag: EditableTag, text: string) {
  const picture = await game.edit({ type: "SetTag", tag, text });
  return (
    picture === null || tagValue(picture, tag) !== tagValue(game.picture, tag)
  );
}

export type SaveTool =
  | "Save"
  | "SaveAsNewGame"
  | "ConfirmSave"
  | "ConfirmDatabase";

export function canSave(picture: GamePicture, tool: SaveTool) {
  return (
    picture.unsaved ||
    picture.canSaveCopy ||
    (tool !== "Save" && picture.file !== null)
  );
}

/**
 * Save updates a PGN game in place. Appending a copy always requires a confirmed destination.
 */
export async function save(
  game: number,
  tool: SaveTool,
  destination: string | undefined,
  tabNow: (game: number) => Tab | undefined,
  change: (change: Change) => void,
  fields?: Partial<Record<EditableTag, string>>,
) {
  // Two confirmations can wait on the same field. When it arrives, the second must also
  // wait for the first save, or both would append the game.
  let pending = answersOnTheirWay(game);
  while (pending !== undefined) {
    await pending;
    pending = answersOnTheirWay(game);
  }
  const tab = tabNow(game);
  const picture = tab?.picture;
  const confirming = tool === "ConfirmSave" || tool === "ConfirmDatabase";
  if (
    picture === undefined ||
    (confirming && tab?.gameData !== "openToSave") ||
    // Rust leaves a rejected tag unchanged. Check the visible values after pending edits.
    (fields &&
      (tab?.gameData === "closed" ||
        Object.entries(fields).some(
          ([tag, value]) =>
            value.trim() !== tagValue(picture, tag as EditableTag).trim(),
        ))) ||
    !canSave(picture, tool)
  ) {
    return false;
  }
  let answer: SaveGameAnswer | null;
  if (tool === "Save" && picture.file !== null) {
    ({ answer } = await ask({ type: "SaveGame", game }));
  } else if (!confirming) {
    change({ type: "setGameData", game, gameData: "openToSave" });
    return false;
  } else if (tool === "ConfirmDatabase") {
    if (!destination || destination === picture.database) return false;
    ({ answer } = await ask({
      type: "AppendDatabaseGame",
      game,
      path: destination,
      editRevision: picture.editRevision,
    }));
  } else if (!destination || !/\.pgn$/i.test(destination)) {
    answer = { type: "Refusal", reason: "noFile", system: null };
  } else {
    ({ answer } = await ask({ type: "SaveGameAs", game, path: destination }));
  }
  if (answer?.type === "Refusal") {
    change({ type: "refuseSave", game, refusal: answer });
  } else if (answer !== null) {
    change({
      type: "drawPicture",
      game,
      picture: answer.picture,
      saveWarning:
        answer.type === "SavedWithWarning" ? answer.warning : undefined,
    });
    if (confirming) {
      change({ type: "setGameData", game, gameData: "closed" });
    }
    return true;
  }
  return false;
}

const refusedSaves: Record<GameFileRefusal, string> = {
  cannotRead: "The file cannot be read.",
  noSuchGame: "The file has no game with this number.",
  noFile: "Choose a PGN file to save this game.",
  fileChanged:
    "The file changed since this game was opened. Save it as a new game.",
  changeInProgress: "Another change to this file is still running. Try again.",
  cannotReplace: "The game cannot be replaced in its file.",
  cannotWrite: "The file cannot be written.",
};

/** The line of a refused save, with what the system said behind it. */
export function refusedSaveLine({ reason, system }: SaveRefusal) {
  return system === null
    ? refusedSaves[reason]
    : `${refusedSaves[reason]} ${system}`;
}

export function closeTab(game: number, change: (change: Change) => void) {
  change({ type: "closeTab", game });
  ask({ type: "CloseGame", game });
}

/**
 * Closes the tab of a game without changes. A tab whose game has changes asks first. A change
 * that the player made right before counts, also while its answer is still on its way.
 */
export async function closeOrAsk(
  game: number,
  tabNow: (game: number) => Tab | undefined,
  change: (change: Change) => void,
  hasDraft?: () => boolean,
) {
  // A copy may still look clean until Chessground delivers the completed move.
  if (tabNow(game)?.picture.canSaveCopy)
    await new Promise<void>((resolve) => setTimeout(resolve, 1));
  let pending = answersOnTheirWay(game);
  while (pending) {
    await pending;
    pending = answersOnTheirWay(game);
  }
  const unsaved = tabNow(game)?.picture.unsaved;
  if (unsaved === true || (unsaved === false && hasDraft?.())) {
    change({ type: "askToClose", game });
  } else if (unsaved === false) {
    closeTab(game, change);
  }
}
