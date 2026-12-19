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
  panel?: PositionPanelState | undefined;
  openingProblem?: string | null | undefined;
  gameData: "closed" | "open" | "openToSave";
  /** The last save, when it was refused and the game has not changed since. */
  refusedSave?: SaveRefusal;
  saveWarning?: string | undefined;
};

export type DocumentTab = { path: string; title: string; page: PageName };
export const sectionKey = Symbol("section");
export type TabKey = number | string | typeof sectionKey;
type Split = readonly [number, TabKey] | readonly [TabKey, number];

export type Shown = {
  recentGames?: readonly RecentGame[];
  documents?: readonly DocumentTab[];
  documentPath?: string | undefined;
  tabs: readonly Tab[];
  page: PageName;
  section?: PageName;
  shownTab: Tab["game"] | undefined;
  /** The board to pair with a page when the player drags its tab. */
  awayFrom?: number | undefined;
  /** Two games or a document or section beside a game. Only the selected tab gets shortcuts. */
  split?: Split | undefined;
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
  | { type: "toggleSplit" }
  | { type: "placeTab"; game: number; side: 0 | 1 }
  | { type: "placeSection"; side: 0 | 1 }
  | { type: "placeDocument"; path: string; side: 0 | 1 }
  | { type: "turnBoard"; game: number }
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
  | { type: "showPage"; page: PageName };

export function tabOrigin(
  shown: Shown,
  change: Extract<Change, { type: "openTab" }>,
) {
  return (
    change.replace ??
    change.origin ??
    shown.shownTab ??
    (shown.split ? shown.awayFrom : undefined)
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

export function sectionTab({ shownTab, documentPath, page, section }: Shown) {
  return shownTab === undefined && documentPath === undefined ? page : section;
}

export function activeSplit({ split, shownTab, documentPath }: Shown) {
  const active = shownTab ?? documentPath ?? sectionKey;
  return split?.some((key) => key === active) ? split : undefined;
}

/** Dropping one half on the other swaps the pair. A page always needs a board beside it. */
export function splitFor(
  shown: Shown,
  key: TabKey,
  side: 0 | 1,
): Split | undefined {
  const split = activeSplit(shown);
  const opposite = split
    ? split[side === 0 ? 1 : 0]
    : (shown.shownTab ?? shown.documentPath ?? sectionKey);
  const other =
    opposite !== key &&
    (typeof key === "number" || typeof opposite === "number")
      ? opposite
      : split?.[side];
  if (typeof other === "number" && other !== key)
    return side === 0 ? [key, other] : [other, key];
  if (
    typeof key === "number" &&
    other !== undefined &&
    typeof other !== "number"
  )
    return side === 0 ? [key, other] : [other, key];
  const board =
    (key === sectionKey
      ? shown.tabs.find((tab) => tab.game === shown.awayFrom)?.game
      : undefined) ?? shown.tabs.find((tab) => tab.game !== key)?.game;
  if (board !== undefined) return side === 0 ? [key, board] : [board, key];
  const document = shown.documents?.at(-1);
  if (document && typeof key === "number")
    return side === 0 ? [key, document.path] : [document.path, key];
  if (typeof key === "number" && shown.section)
    return side === 0 ? [key, sectionKey] : [sectionKey, key];
  return undefined;
}

function selectTab(shown: Shown, game: number | undefined): Shown {
  const { split } = shown;
  const previous = shown.shownTab ?? shown.awayFrom;
  if (game !== undefined && split && !split.some((key) => key === game)) {
    const replaceLeft =
      typeof split[1] !== "number" ||
      (typeof split[0] === "number" && previous === split[0]);
    shown = {
      ...shown,
      split: replaceLeft ? [game, split[1]] : [split[0], game],
    };
  }
  return {
    ...shown,
    shownTab: game,
    awayFrom: game === undefined ? previous : undefined,
    tabs: shown.tabs.map((tab) =>
      tab.game === shown.shownTab &&
      tab.game !== game &&
      tab.gameData !== "closed"
        ? { ...tab, gameData: "closed" }
        : tab,
    ),
  };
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
      const selected =
        change.background ||
        (change.fromDocument !== undefined &&
          (shown.shownTab !== undefined ||
            change.fromDocument !== shown.documentPath)) ||
        (change.origin !== undefined &&
          (change.origin !== shown.shownTab || origin?.gameData !== "closed"))
          ? shown
          : selectTab(shown, change.game);
      // Rust answers a game of a file that is open already with that open game.
      if (selected.tabs.some((tab) => tab.game === change.game))
        return selected;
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
      if (change.replace !== undefined) {
        return {
          ...selected,
          tabs: selected.tabs.map((tab) =>
            tab.game === change.replace
              ? { ...opened, bottomSide: tab.bottomSide }
              : tab,
          ),
        };
      }
      return {
        ...selected,
        tabs: [...selected.tabs, opened],
      };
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
      return selectTab(shown, change.game);
    case "toggleSplit": {
      const pair = activeSplit(shown);
      if (pair)
        return {
          ...shown,
          split: undefined,
          awayFrom:
            pair.some((key) => key === sectionKey) &&
            shown.shownTab === undefined
              ? pair.find((key) => typeof key === "number")
              : undefined,
        };
      const { tabs, shownTab } = shown;
      if (shownTab === undefined) {
        if (shown.documentPath === undefined)
          return apply(shown, { type: "placeSection", side: 0 });
        const board =
          tabs.find((tab) => tab.fromDocument === shown.documentPath) ??
          tabs.at(-1);
        if (!board) return shown;
        return { ...shown, split: [shown.documentPath, board.game] };
      }
      const index = tabs.findIndex(({ game }) => game === shownTab);
      const next = tabs[index + 1] ?? tabs[index - 1];
      if (!next) return { ...shown, split: splitFor(shown, shownTab, 1) };
      return {
        ...shown,
        split: tabs[index + 1] ? [shownTab, next.game] : [next.game, shownTab],
      };
    }
    case "placeSection": {
      const section = sectionTab(shown);
      const split = splitFor(shown, sectionKey, change.side);
      if (!section || !split) return shown;
      return selectTab(
        { ...shown, split, section, page: section, documentPath: undefined },
        undefined,
      );
    }
    case "placeTab":
    case "placeDocument": {
      const key = change.type === "placeTab" ? change.game : change.path;
      const split = splitFor(shown, key, change.side);
      if (!split) return shown;
      if (typeof key === "number") {
        if (!shown.tabs.some((tab) => tab.game === key)) return shown;
        return {
          ...selectTab(shown, key),
          split,
          ...(split.some((item) => item === sectionKey) && {
            section: shown.page,
          }),
        };
      }
      const document = shown.documents?.find((item) => item.path === key);
      if (!document) return shown;
      return selectTab(
        { ...shown, split, page: document.page, documentPath: key },
        undefined,
      );
    }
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
      const place = shown.tabs.findIndex((tab) => tab.game === change.game);
      const tabAtRight = shown.tabs[place + 1];
      const tabAtLeft = shown.tabs[place - 1];
      const other = shown.split?.some((key) => key === change.game)
        ? shown.split.find((game) => game !== change.game)
        : undefined;
      const origin =
        shown.shownTab === change.game && typeof other !== "number"
          ? shown.documents?.find(
              (d) =>
                d.path ===
                (typeof other === "string"
                  ? other
                  : shown.tabs[place]?.fromDocument),
            )
          : undefined;
      return {
        ...withoutQuestionOf(shown, change.game),
        ...(origin && { page: origin.page, documentPath: origin.path }),
        split: other === undefined ? shown.split : undefined,
        awayFrom:
          other === undefined && shown.awayFrom !== change.game
            ? shown.awayFrom
            : undefined,
        tabs: shown.tabs.filter((tab) => tab.game !== change.game),
        shownTab:
          shown.shownTab === change.game
            ? origin || other === sectionKey
              ? undefined
              : typeof other === "number"
                ? other
                : (tabAtRight ?? tabAtLeft)?.game
            : shown.shownTab,
      };
    }
    case "openDocument": {
      const current = shown.documents ?? [];
      const { document } = change;
      const documents = current.some((d) => d.path === document.path)
        ? current.map((d) => (d.path === document.path ? document : d))
        : [...current, document];
      if (change.background) return { ...shown, documents };
      const { split } = shown;
      return selectTab(
        {
          ...shown,
          split:
            split &&
            typeof split[0] !== "number" &&
            typeof split[1] === "number"
              ? [document.path, split[1]]
              : split &&
                  typeof split[1] !== "number" &&
                  typeof split[0] === "number"
                ? [split[0], document.path]
                : split,
          documents,
          page: document.page,
          documentPath: document.path,
        },
        undefined,
      );
    }
    case "closeDocument": {
      const documents = (shown.documents ?? []).filter(
        (d) => d.path !== change.path,
      );
      const paired = shown.split?.some((key) => key === change.path);
      const board = paired
        ? shown.split?.find((key) => typeof key === "number")
        : undefined;
      const remaining = paired
        ? { ...shown, documents, split: undefined, awayFrom: undefined }
        : { ...shown, documents };
      if (shown.documentPath !== change.path) return remaining;
      return {
        ...remaining,
        page: shown.section ?? "Home",
        documentPath: undefined,
        shownTab: shown.shownTab ?? board,
      };
    }
    case "showPage":
      return selectTab(
        {
          ...shown,
          page: change.page,
          section: change.page,
          documentPath: undefined,
        },
        undefined,
      );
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
