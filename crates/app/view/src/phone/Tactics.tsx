import { useEffect, useMemo, useRef } from "react";
import type { Component, PageApp } from "../component";
import { components } from "../components/list";
import type { GamePicture } from "../generated/GamePicture";
import { ask } from "../ipc";
import { Page } from "./Databases";
import styles from "./Phone.module.css";

const listed: readonly Component[] = components;
/** Nothing where the list of components leaves the page out. */
export const TacticsView = listed.find(({ name }) => name === "Tactics")?.page
  ?.view;

const { framePage, tactics } = styles;

type Opened = { game: number; picture: GamePicture };

/** What the page of the desktop can ask of a phone, which has one board and no documents. */
export function tacticsApp(
  isShown: () => boolean,
  show: () => void,
  openGame: (opened: Opened) => void,
): PageApp {
  return {
    showPage: show,
    openDocument: () => {},
    closeDocument: () => {},
    renameDocument: () => {},
    tell: () => {},
    followSelection: () => isShown,
    openOnBoard({ game, picture, background }) {
      // The player has left the page before the puzzle came.
      if (background) void ask({ type: "CloseGame", game });
      else openGame({ game, picture });
    },
  };
}

/** The page Tactics of the desktop. It keeps its place while the player looks at the board. */
export function TacticsPage({
  active,
  show,
  back,
  openGame,
}: {
  active: boolean;
  show: () => void;
  back: () => void;
  openGame: (opened: Opened) => void;
}) {
  const newest = useRef({ active, show, openGame });
  useEffect(() => {
    newest.current = { active, show, openGame };
  });
  const app = useMemo(
    () =>
      tacticsApp(
        () => newest.current.active,
        () => newest.current.show(),
        (opened) => newest.current.openGame(opened),
      ),
    [],
  );
  if (!TacticsView) return null;
  return (
    <div hidden={!active}>
      <Page title="Tactics" back={back}>
        <div className={`${framePage} ${tactics}`}>
          <TacticsView app={app} active={active} />
        </div>
      </Page>
    </div>
  );
}
