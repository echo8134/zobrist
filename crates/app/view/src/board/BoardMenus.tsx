import { Redo, Save, SavePlus, Undo } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Menu, type MenuEntries } from "../controls/Menu";
import { variationTools } from "../controls/moveTools";
import { answersOnTheirWay, ask } from "../ipc";
import styles from "./BoardMenus.module.css";
import type { Faces, Tiles } from "./BoardPage";
import {
  type Change,
  type NotationTool,
  openTab,
  type SaveTool,
  type Tab,
} from "./tabs";

const {
  row: menuRow,
  title,
  group,
  copied: status,
  layout: layoutLine,
} = styles;

type BoardMenu = {
  name: "Game" | "Edit" | "View" | "Layout";
  entries: MenuEntries;
};

export function useBoardMenus(
  { game, panel, picture }: Tab,
  change: (change: Change) => void,
  useTool: (tool: NotationTool) => void,
  save: (tool: SaveTool) => void,
  faces: Faces,
  tiles: Tiles,
) {
  const [copied, setCopied] = useState<{ format: "FEN" | "PGN" }>();
  const [exportError, setExportError] = useState<{
    picture: Tab["picture"];
    reason: string;
  }>();

  useEffect(() => {
    if (copied === undefined) return;
    const timer = window.setTimeout(() => setCopied(undefined), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);

  async function pgnText() {
    await answersOnTheirWay(game);
    const answer = await ask({ type: "GamePgn", game });
    if ("error" in answer) {
      setExportError({ picture, reason: answer.error });
      return null;
    }
    setExportError(undefined);
    return answer.text;
  }

  async function copy(format: "FEN" | "PGN") {
    const text = format === "FEN" ? picture.fen : pgnText();
    const contents = Promise.resolve(text).then((value) => {
      if (value === null) throw new Error("There is no PGN to copy.");
      return new Blob([value], { type: "text/plain" });
    });
    // Start the write during the click. Its contents can arrive after the gesture expires.
    try {
      await navigator.clipboard.write([
        new ClipboardItem({ "text/plain": contents }),
      ]);
    } catch (error) {
      if ((await text) !== null) throw error;
      return;
    }
    setCopied({ format });
  }

  async function openSetup() {
    change({
      type: "setPanel",
      game,
      panel: { type: "openingSetup", status: "pending" },
    });
    const { draft } = await ask({
      type: "DescribePosition",
      input: { type: "Fen", fen: picture.fen },
    });
    change({
      type: "setPanel",
      game,
      panel:
        draft === null
          ? undefined
          : {
              type: "setup",
              draft: { position: draft, raw: null, tool: null },
            },
    });
  }
  const inMode = panel !== undefined;
  // Scaffolding for one step. A mode shows the board page of today, because its panel has no
  // place among the tiles yet.
  const asTiles = tiles.shown && !inMode;
  const saves = [
    {
      name: "Save",
      shortcut: "Ctrl+S",
      icon: Save,
      disabled: inMode || !picture.unsaved,
      run: () => save("Save"),
    },
    {
      name: "Save as new game",
      icon: SavePlus,
      disabled: inMode || (picture.file === null && !picture.unsaved),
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
          disabled: inMode,
          run: () => change({ type: "setGameData", game, gameData: "open" }),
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
        { name: "Set up position…", disabled: inMode, run: openSetup },
        { separator: "variations" },
        ...variations,
      ],
    },
    {
      name: "View",
      entries: [
        turn,
        { separator: "panes" },
        ...(asTiles
          ? tiles.view
          : faces.flatMap(({ name, pane }) =>
              pane
                ? [
                    {
                      name,
                      checked: pane.checked,
                      run: pane.toggle,
                      disabled: inMode,
                    },
                  ]
                : [],
            )),
        { separator: "tiles" },
        {
          name: "Show as tiles",
          checked: tiles.shown,
          disabled: inMode,
          run: tiles.toggle,
        },
      ],
    },
    ...(asTiles ? [{ name: "Layout" as const, entries: tiles.layout }] : []),
  ];
  return {
    menus,
    asTiles,
    turn,
    notation: [saves, history, variations],
    copied: copied?.format,
    exportError:
      exportError?.picture === picture ? exportError.reason : undefined,
  };
}

export function BoardMenus({
  menus,
  copied,
  layout,
}: Pick<ReturnType<typeof useBoardMenus>, "menus" | "copied"> & {
  /** The layout of the tiles and their number, for the right end of the row. */
  layout: string | undefined;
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
      <output className={status}>{copied && `Copied ${copied}`}</output>
      {layout && <output className={layoutLine}>{layout}</output>}
    </div>
  );
}
