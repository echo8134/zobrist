import { Redo, Save, SavePlus, Undo } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Menu, type MenuEntries } from "../controls/Menu";
import { variationTools } from "../controls/moveTools";
import { answersOnTheirWay, ask, errorText } from "../ipc";
import styles from "./BoardMenus.module.css";
import type { Tiles } from "./BoardPage";
import { openSetup } from "./positionSetup";
import {
  type Change,
  canSave,
  type NotationTool,
  openTab,
  type SaveTool,
  type Tab,
} from "./tabs";

const { row: menuRow, title, group, copied: status } = styles;

type BoardMenu = {
  name: "Game" | "Edit" | "View" | "Layout";
  entries: MenuEntries;
};

export function useBoardMenus(
  { game, panel, picture, bottomSide }: Tab,
  change: (change: Change) => void,
  useTool: (tool: NotationTool) => void,
  save: (tool: SaveTool) => void,
  openAppearance: () => void,
  tiles: Tiles,
) {
  const [result, setResult] = useState<
    { picture: Tab["picture"] } & (
      | { copied: "FEN" | "PGN" }
      | { error: string }
    )
  >();
  const latestCopy = useRef(0);
  const current = result?.picture === picture ? result : undefined;

  useEffect(() => {
    if (!result || !("copied" in result)) return;
    const timer = window.setTimeout(() => setResult(undefined), 1500);
    return () => window.clearTimeout(timer);
  }, [result]);

  async function pgnText() {
    await answersOnTheirWay(game);
    const answer = await ask({ type: "GamePgn", game });
    if ("error" in answer) throw new Error(answer.error);
    if (answer.text === null) throw new Error("There is no PGN to copy.");
    return answer.text;
  }

  async function copy(format: "FEN" | "PGN") {
    const request = ++latestCopy.current;
    setResult(undefined);
    const text = format === "FEN" ? picture.fen : pgnText();
    const contents = Promise.resolve(text).then(
      (value) => new Blob([value], { type: "text/plain" }),
    );
    // Start the write during the click, even when the PGN is still pending.
    async function write() {
      await navigator.clipboard.write([
        new ClipboardItem({ "text/plain": contents }),
      ]);
    }
    // A denied write may never read the contents. Observe both failures.
    const [data, clipboard] = await Promise.allSettled([contents, write()]);
    if (request !== latestCopy.current) return;
    if (format === "PGN" && data.status === "rejected") {
      setResult({
        picture,
        error: `This game cannot be written as PGN. ${errorText(data.reason)}`,
      });
    } else if (data.status === "rejected" || clipboard.status === "rejected") {
      setResult({
        picture,
        error: `Could not copy ${format} to the clipboard.`,
      });
    } else {
      setResult({ picture, copied: format });
    }
  }

  const setup = () => openSetup(game, picture.fen, change);
  const inMode = panel !== undefined;
  const saves = [
    {
      name: "Save",
      shortcut: "Ctrl+S",
      icon: Save,
      disabled: inMode || !canSave(picture, "Save"),
      run: () => save("Save"),
    },
    {
      name: "Save as new game",
      icon: SavePlus,
      disabled: inMode || !canSave(picture, "SaveAsNewGame"),
      run: (clickCount = 1) => {
        if (clickCount <= 1) save("SaveAsNewGame");
      },
    },
  ];
  const history = [
    {
      name: "Undo",
      shortcut: "Ctrl+Z",
      icon: Undo,
      disabled: inMode || !picture.canUndo,
      run: () => useTool("Undo"),
    },
    {
      name: "Redo",
      shortcut: "Ctrl+Y",
      icon: Redo,
      disabled: inMode || !picture.canRedo,
      run: () => useTool("Redo"),
    },
  ];
  const variations = variationTools(picture, useTool, inMode);
  const turn = {
    name: "Turn the board",
    disabled: false,
    run: () => change({ type: "turnBoard", game }),
  };
  const menus: BoardMenu[] = [
    {
      name: "Game",
      entries: [
        { name: "New game", disabled: inMode, run: () => openTab(change) },
        { separator: "saving" },
        ...saves,
        { separator: "game data" },
        {
          name: "Edit game data…",
          shortcut: "F2",
          disabled: inMode,
          run: () => change({ type: "setGameData", game, gameData: "open" }),
        },
        {
          name: "Analyse this game…",
          disabled: inMode || !tiles.showEvaluation || !picture.notation.length,
          run: () => tiles.showEvaluation?.(),
        },
        {
          name: "Guess the moves…",
          disabled: inMode || !picture.notation.length,
          run: () =>
            change({
              type: "setPanel",
              game,
              panel: {
                type: "guess",
                training: {
                  from: picture.place,
                  side: bottomSide,
                  guesses: [],
                },
              },
            }),
        },
      ],
    },
    {
      name: "Edit",
      entries: [
        ...history,
        { separator: "clipboard" },
        { name: "Copy FEN", disabled: inMode, run: () => copy("FEN") },
        { name: "Copy PGN", disabled: inMode, run: () => copy("PGN") },
        {
          name: "Paste PGN…",
          disabled: inMode,
          run: () =>
            change({
              type: "setPanel",
              game,
              panel: { type: "paste", text: "" },
            }),
        },
        { separator: "position" },
        {
          name: "Set up position…",
          disabled: inMode,
          run: setup,
        },
        { separator: "variations" },
        ...variations,
      ],
    },
    {
      name: "View",
      entries: [
        turn,
        { name: "Board appearance…", run: openAppearance, disabled: inMode },
        { separator: "tiles" },
        ...tiles.view.map((entry) =>
          inMode && "run" in entry ? { ...entry, disabled: true } : entry,
        ),
      ],
    },
  ];
  if (!inMode) menus.push({ name: "Layout", entries: tiles.layout });
  return {
    menus,
    setup,
    turn,
    notation: [saves, history, variations],
    copied: current && "copied" in current ? current.copied : undefined,
    copyError: current && "error" in current ? current.error : undefined,
  };
}

export function BoardMenus({
  menus,
  copied,
  navigation,
  engine,
  databases,
}: Pick<ReturnType<typeof useBoardMenus>, "menus" | "copied"> & {
  navigation: ReactNode;
  engine: ReactNode;
  databases: ReactNode;
}) {
  const [open, setOpen] = useState<BoardMenu["name"]>();
  const row = useRef<HTMLDivElement>(null);
  return (
    <div className={menuRow} ref={row}>
      {menus.map(({ name, entries }) => (
        <div className={group} key={name}>
          <button
            type="button"
            className={title}
            aria-label={name}
            aria-haspopup="menu"
            aria-expanded={open === name}
            onClick={() => setOpen(open === name ? undefined : name)}
            onPointerMove={() => {
              if (open !== undefined && open !== name) setOpen(name);
            }}
          >
            {name}
          </button>
          {open === name && (
            <Menu
              name={name}
              entries={entries}
              placement={{ titles: row }}
              onClose={(reason) => {
                if (reason === "dismiss")
                  row.current
                    ?.querySelector<HTMLButtonElement>('[aria-expanded="true"]')
                    ?.focus();
                setOpen(undefined);
              }}
            />
          )}
        </div>
      ))}
      {engine}
      {databases}
      {navigation}
      <output className={status}>{copied && `Copied ${copied}`}</output>
    </div>
  );
}
