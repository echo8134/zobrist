import {
  ChevronDown,
  ClipboardPaste,
  FolderOpen,
  History,
  PencilLine,
} from "lucide-react";
import { useRef, useState } from "react";
import { Menu, type MenuPoint } from "../controls/Menu";
import { errorText } from "../ipc";
import type { Boards } from "./BoardPage";
import styles from "./MiniSelection.module.css";
import { type RecentGame, reopenRecent, type Tab } from "./tabs";

const { selection } = styles;

export function MiniSelection({
  tab,
  boards,
  setup,
}: {
  tab: Tab;
  boards: Boards;
  setup: () => void;
}) {
  const { change, now } = boards;
  const recent = boards.recentGames();
  const trigger = useRef<HTMLButtonElement>(null);
  const [point, setPoint] = useState<MenuPoint>();
  const [problem, setProblem] = useState("");
  const [pending, setPending] = useState(false);
  async function reopen(item: RecentGame) {
    setProblem("");
    setPending(true);
    try {
      await reopenRecent(item, tab.game, now, change);
    } catch (error) {
      setProblem(errorText(error));
    } finally {
      setPending(false);
    }
  }
  return (
    <div className={selection}>
      <button
        type="button"
        onClick={() => change({ type: "showPage", page: "Home" })}
      >
        <FolderOpen aria-hidden="true" />
        Open game
      </button>
      <button
        type="button"
        onClick={() =>
          change({
            type: "setPanel",
            game: tab.game,
            panel: {
              type: "paste",
              combined: true,
              text: tab.pasteDraft ?? "",
            },
          })
        }
      >
        <ClipboardPaste aria-hidden="true" />
        Paste PGN / FEN
      </button>
      <button type="button" onClick={setup}>
        <PencilLine aria-hidden="true" />
        Board editor
      </button>
      {recent.length > 0 && (
        <>
          <button
            type="button"
            ref={trigger}
            disabled={pending}
            aria-haspopup="menu"
            aria-expanded={!!point}
            onClick={({ currentTarget }) => {
              const { left, bottom } = currentTarget.getBoundingClientRect();
              setPoint({ x: left, y: bottom });
            }}
          >
            <History aria-hidden="true" />
            Recent games
            <ChevronDown aria-hidden="true" />
          </button>
          {point && (
            <Menu
              name="Recent games"
              placement={{ point }}
              entries={recent.map((item) => ({
                name: `${item.name} · ${item.target.path.split(/[\\/]/).at(-1)} #${item.target.number}`,
                disabled: false,
                run: () => void reopen(item),
              }))}
              onClose={(reason) => {
                if (reason === "dismiss") trigger.current?.focus();
                setPoint(undefined);
              }}
            />
          )}
        </>
      )}
      {problem && <p role="alert">{problem}</p>}
    </div>
  );
}
