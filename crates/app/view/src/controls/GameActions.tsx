import { ChevronDown } from "lucide-react";
import { useContext, useRef, useState } from "react";
import { ReceivingBoards } from "../component";
import type { InsertedGame } from "../generated/InsertedGame";
import type { NotationMove } from "../generated/NotationMove";
import { ask } from "../ipc";
import page from "./DocumentPage.module.css";
import type { GameAction } from "./GameRows";
import {
  Menu,
  type MenuAction,
  type MenuGroup,
  type MenuPoint,
  type Submenu,
} from "./Menu";

const { trigger } = page;

/** The games of a collection, or of the version of a PGN file that the list shows. */
type ChosenGames = {
  path: string;
  pgn_version?: string;
  numbers: number[];
};

async function copyPgn(games: ChosenGames) {
  const contents = ask({
    type: "UseDatabaseGames",
    ...games,
    action: { type: "Copy" },
  }).then(({ text }) => {
    if (text === null) throw new Error("There is no PGN to copy.");
    return new Blob([text], { type: "text/plain" });
  });
  // Start the write during the click, even when the PGN is still pending.
  async function write() {
    await navigator.clipboard.write([
      new ClipboardItem({ "text/plain": contents }),
    ]);
  }
  // A denied write may never read the contents. Observe both failures.
  const [data, clipboard] = await Promise.allSettled([contents, write()]);
  if (data.status === "rejected") throw data.reason;
  if (clipboard.status === "rejected")
    throw new Error("Could not copy PGN to the clipboard.");
}

/** Tells what happened, or nothing if the player chose no destination. */
export async function runGameAction(
  games: ChosenGames,
  action: Extract<GameAction, "Copy" | "Export" | "Train">,
  created: (path: string) => void,
) {
  const count =
    games.numbers.length === 1 ? "1 game" : `${games.numbers.length} games`;
  if (action === "Copy") {
    await copyPgn(games);
    return `Copied ${count}`;
  }
  const { path: destination } =
    action === "Export"
      ? await ask({ type: "PickPgnPath", choice: "New", folder: null })
      : await ask({ type: "PickNewDatabasePath" });
  if (!destination) return;
  await ask({
    type: "UseDatabaseGames",
    ...games,
    action: { type: action, destination },
  });
  if (action === "Export") return `Exported ${count}`;
  created(destination);
  return `Created a training collection with ${count}`;
}

function moveAt(
  line: readonly NotationMove[],
  place: readonly number[],
): NotationMove | undefined {
  for (const move of line) {
    if (move.place.join() === place.join()) return move;
    for (const variation of move.variations) {
      const found = moveAt(variation, place);
      if (found) return found;
    }
  }
  return undefined;
}

/**
 * Makes the menu entry that puts a whole game on one of the open boards. There is none without
 * such a board. `run` shows what happened or why nothing did.
 */
export function useInsertEntry(run: (work: () => Promise<string>) => void) {
  const boards = useContext(ReceivingBoards);
  return (
    source: Omit<InsertedGame, "game">,
  ): MenuAction | Submenu | undefined => {
    const entries = boards.map(({ id, draw, name }) => ({
      name,
      disabled: false,
      run: () =>
        run(async () => {
          const { answer } = await ask({
            type: "InsertGame",
            game: id,
            ...source,
          });
          if (answer.type === "Refused") throw new Error(answer.reason);
          if (answer.type === "Present")
            return `${name} already has all moves of this game`;
          draw(answer.picture);
          const move = moveAt(answer.picture.notation, answer.after);
          return move
            ? `Inserted after ${move.number}${move.side === "white" ? "." : "..."} ${move.text}`
            : "Inserted at the start";
        }),
    }));
    const [only] = entries;
    if (only && entries.length === 1)
      return { ...only, name: `Insert into ${only.name}` };
    return only && { name: "Insert into", entries };
  };
}

/** The button in the bar with everything that the menu of a selected game offers. */
export function GameActions({
  entries,
  disabled,
}: {
  entries: readonly (MenuAction | Submenu | MenuGroup)[];
  disabled: boolean;
}) {
  const [menu, setMenu] = useState<MenuPoint>();
  const [submenu, setSubmenu] = useState<string | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        type="button"
        ref={button}
        className={trigger}
        aria-haspopup="menu"
        aria-expanded={!!menu}
        disabled={disabled}
        title="Actions for the selected games"
        onClick={(event) => {
          const { left, bottom } = event.currentTarget.getBoundingClientRect();
          setSubmenu(null);
          setMenu({ x: left, y: bottom });
        }}
      >
        Actions
        <ChevronDown aria-hidden="true" />
      </button>
      {menu && (
        <Menu
          name="Actions"
          placement={{ point: menu, submenu, onSubmenu: setSubmenu }}
          entries={entries}
          onClose={(reason) => {
            setMenu(undefined);
            if (reason === "dismiss") button.current?.focus();
          }}
        />
      )}
    </>
  );
}
