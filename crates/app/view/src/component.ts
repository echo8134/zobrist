import type { LucideIcon } from "lucide-react";
import { createContext, type ReactNode } from "react";
import type { ChangedGameFile } from "./generated/ChangedGameFile";
import type { DesktopRequest } from "./generated/DesktopRequest";
import type { GamePicture } from "./generated/GamePicture";
import type { Response } from "./generated/Response";

/** One topic of the app. It offers faces. The frame decides where a face stands and whether it shows. */
export type Component = {
  /** Unique. The label in the icon bar, the heading of the page, and the key of the layout. */
  name: string;
  /** The PGN file that takes a game without a file. At most one component answers. */
  saveTarget?: () => string | undefined;
} & (
  | { beside: Beside; page?: undefined; home?: undefined; hears?: undefined }
  | {
      beside?: Beside;
      page: Page;
      /** A section on Home, in the order of the list. */
      home?: (props: { app: PageApp }) => ReactNode;
      /** What the component does when a fact is told. It runs also while no face of the component is shown. */
      hears?: {
        [Notice in keyof Notices]?: (
          detail: Notices[Notice],
          app: PageApp,
        ) => void;
      };
    }
);

type Beside = {
  /**
   * The face beside the board, which is also the content of a tile. It lives while its board
   * is shown and its pane is on or its tile is open. A tile is a container with the name
   * `tile`, so the stylesheet of a face asks that container for the rules of a tile and for
   * the size of its box. The code of a face does not know where it stands.
   */
  view: (props: { game: Game; app: App }) => ReactNode;
  /** In a mode, the board page removes the faces. A face that says this is only hidden, so its running task goes on. */
  keepAlive?: true;
  /** The facts of the tiles that show the face. The frame builds a kind of tile from them. */
  tile: {
    /** The word for one tile: `Engine` for the component Engines. Unique among the components. */
    name: string;
    /** How many tiles of the kind may be open. Infinity leaves it to the limit of the page. */
    limit: number;
    /** The smallest size in pixels at which nothing of the face is cut off. */
    minimum: { width: number; height: number };
    /** Where the automatic layout puts the tile: under the board, or by the notation. */
    zone: "Board" | "Notation";
  };
};
type Page = { icon: LucideIcon; view: (props: { app: PageApp }) => ReactNode };

// A closed tile stays mounted until its fade ends.
export const FaceShown = createContext(true);

/** The game on the board as one render of a face sees it. */
export type Game = {
  id: number;
  /** The whole game as Rust last answered. */
  picture: GamePicture;
  /**
   * Sends one edit or one walk to Rust and draws the picture of the answer. Resolves to that
   * picture, or to null when Rust answered none. A walk keeps the line of a refused save, and
   * an edit clears it.
   */
  edit(request: GameEdit): Promise<GamePicture | null>;
  /** Draws a picture that Rust answered to a request of the component's own. With `from`, only while the board still stands there. */
  draw(picture: GamePicture, from?: BoardPlace): void;
};

type AskedOfGame = Extract<DesktopRequest, { game: number }>;
/** Every request about one game that Rust answers with the new picture, without the game. */
export type GameEdit = {
  [Type in AskedOfGame["type"]]: Extract<Response, { type: Type }> extends {
    picture: GamePicture | null;
  }
    ? Omit<Extract<AskedOfGame, { type: Type }>, "game">
    : never;
}[AskedOfGame["type"]];

/** Where the board stands: the revision of the game and the place in it. */
export type BoardPlace = Pick<GamePicture, "revision" | "place">;

export function sameBoardPlace(left: BoardPlace, right: BoardPlace) {
  return (
    left.revision === right.revision && left.place.join() === right.place.join()
  );
}

/** The key of Save. It works in a field too, so a field sends its text before the save. */
export function isSaveKey({
  key,
  ctrlKey,
  shiftKey,
}: Pick<KeyboardEvent, "key" | "ctrlKey" | "shiftKey">) {
  return ctrlKey && !shiftKey && key.toLowerCase() === "s";
}

export type App = {
  /** Puts a game that Rust opened on a board and shows that board. */
  openOnBoard(opened: { game: number; picture: GamePicture }): void;
  /** Tells a fact to the frame and to every component that hears it. */
  tell<Notice extends keyof Notices>(
    notice: Notice,
    detail: Notices[Notice],
  ): void;
};
/** Only a component with a page can show a page, and only its own. */
export type PageApp = App & { showPage(): void };

/** The facts that cross components. A component never calls another one. */
export type Notices = {
  /** Games were written into this PGN file. */
  gamesWritten: { path: string };
  /** A game of a file moved in its file or left it. */
  gameFileChanged: ChangedGameFile;
  /** The player dropped paths on the window. */
  pathsDropped: { paths: string[] };
};
