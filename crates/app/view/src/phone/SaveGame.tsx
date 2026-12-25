import { useEffect, useState } from "react";
import {
  type Change,
  canSave,
  gameOf,
  refusedSaveLine,
  save,
  setTag,
  type Tab,
  tagValue,
} from "../board/tabs";
import { ask, errorText } from "../ipc";
import { DatabaseRows, Page, titleOf, type useDatabases } from "./Databases";
import styles from "./Phone.module.css";

const { text, refusal, form } = styles;

const players = ["White", "Black"] as const;

/** What the player must know about the last save of a game. */
export const saveMessage = ({
  refusedSave,
  saveWarning,
}: Pick<Tab, "refusedSave" | "saveWarning">) =>
  refusedSave ? refusedSaveLine(refusedSave) : saveWarning;

/** Gives the game on the board its place in a database, which can be a new one. */
export function SaveGame({
  tab,
  tabNow,
  change,
  state: { databases, load },
  back,
}: {
  tab: Tab;
  tabNow: (game: number) => Tab | undefined;
  change: (change: Change) => void;
  state: Pick<ReturnType<typeof useDatabases>, "databases" | "load">;
  back: () => void;
}) {
  const { game, picture } = tab;
  const [names, setNames] = useState({
    White: tagValue(picture, "White"),
    Black: tagValue(picture, "Black"),
  });
  const [newName, setNewName] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<string>();
  const [problem, setProblem] = useState<string>();
  useEffect(() => void load(), [load]);

  async function saveIn(choose: () => Promise<string | null>) {
    setSaving(true);
    setProblem(undefined);
    try {
      const path = await choose();
      if (path === null) return;
      for (const player of players)
        if (names[player].trim() !== tagValue(picture, player))
          await setTag(
            gameOf({ game, picture }, change),
            player,
            names[player],
          );
      if (await save(game, "ConfirmDatabase", path, tabNow, change))
        setSaved(titleOf(path.slice(path.lastIndexOf("/") + 1)));
    } catch (error) {
      setProblem(errorText(error));
    } finally {
      // A new database stays even if the game could not be saved in it.
      await load();
      setSaving(false);
    }
  }
  const create = () =>
    saveIn(async () => {
      const name = newName.trim();
      const { path } = await ask({ type: "PickNewDatabasePath", name });
      if (path !== null)
        await ask({
          type: "ComposeDatabase",
          sources: [],
          destination: path,
          backup: false,
        });
      return path;
    });
  const failure = problem ?? saveMessage(tab);
  const off = saving || !canSave(picture, "Save");
  return (
    <Page title="Save game" back={back}>
      {failure && (
        <p className={`${text} ${refusal}`} role="alert">
          {failure}
        </p>
      )}
      {saved && (
        <p className={text} role="status">
          Saved in {saved}.
        </p>
      )}
      <form
        className={form}
        onSubmit={(event) => {
          event.preventDefault();
          void create();
        }}
      >
        {players.map((player) => (
          <label key={player}>
            {player}
            <input
              value={names[player]}
              disabled={off}
              onChange={(event) =>
                setNames({ ...names, [player]: event.target.value })
              }
            />
          </label>
        ))}
        <label>
          New database
          <input
            value={newName}
            disabled={off}
            onChange={(event) => setNewName(event.target.value)}
          />
        </label>
        <button
          type="submit"
          className="actionButton"
          disabled={off || newName.trim() === ""}
        >
          Create and save
        </button>
      </form>
      {databases && databases.length > 0 && (
        <p className={text}>Or save in one of these databases:</p>
      )}
      <DatabaseRows
        databases={databases ?? []}
        off={off}
        open={({ path }) => void saveIn(async () => path)}
      />
    </Page>
  );
}
