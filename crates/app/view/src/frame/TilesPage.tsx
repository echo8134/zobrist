import { X } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import menuStyles from "../board/BoardMenus.module.css";
import { Menu, type MenuEntries } from "../controls/Menu";
import styles from "./TilesPage.module.css";
import {
  addTile,
  arrange,
  closeTile,
  evenOut,
  kinds,
  layOutAutomatically,
  mayAdd,
  type Rectangle,
  resizeAtGap,
  type Tile,
  type TileKind,
  type Tiling,
} from "./tiles";

const { row, group, title } = menuStyles;
const {
  page: pageClass,
  status,
  area: areaClass,
  layer: layerClass,
  gliding: glidingClass,
  empty,
  tile: tileClass,
  added: addedClass,
  leaving: leavingClass,
  name: nameClass,
  boardPart,
  square,
  close: closeClass,
  gap: gapClass,
} = styles;

const kindNames = Object.keys(kinds) as TileKind[];

const box = ({ x, y, width, height }: Rectangle) => ({
  left: x,
  top: y,
  width,
  height,
});

/** In this step a tile is empty and shows its name. The board also shows where its squares will stand. */
const face = ({ name, kind }: Tile) =>
  kind === "Board" ? (
    <div className={boardPart}>
      <div className={square}>{name}</div>
    </div>
  ) : (
    <p className={nameClass}>{name}</p>
  );

type Props = { tiling: Tiling; onChange: (tiling: Tiling) => void };

export function TilesPage({ tiling, onChange }: Props) {
  const menuRow = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const [openMenu, setOpenMenu] = useState<string>();
  const [page, setPage] = useState<{
    width: number;
    height: number;
    gap: number;
  }>();
  const [gliding, setGliding] = useState(false);
  // A tile that was open when the page was shown does not fade in.
  const [added, setAdded] = useState<ReadonlySet<string>>(new Set());
  const [leaving, setLeaving] = useState<
    readonly { tile: Tile; rectangle: Rectangle }[]
  >([]);

  useLayoutEffect(() => {
    const element = layer.current;
    const area = element?.parentElement;
    if (!element || !area) return;
    const gap = Number.parseFloat(
      getComputedStyle(element).getPropertyValue("--tile-gap"),
    );
    const measure = () => {
      const { clientWidth: width, clientHeight: height } = element;
      setPage((before) =>
        before?.width === width && before.height === height
          ? before
          : { width, height, gap },
      );
    };
    measure();
    const sizes = new ResizeObserver((entries) => {
      // The layer also grows when the tiles need more room. Only a new size of the window ends a glide.
      if (entries.some(({ target }) => target === area)) setGliding(false);
      measure();
    });
    sizes.observe(element);
    sizes.observe(area, { box: "border-box" });
    return () => sizes.disconnect();
  }, []);

  const drawn = arrange(
    tiling,
    page ?? { width: 0, height: 0 },
    page?.gap ?? 0,
  );
  function change(next: Tiling) {
    setGliding(true);
    onChange(next);
  }
  function add(kind: TileKind) {
    const next = addTile(tiling, kind, drawn);
    setAdded(
      new Set([
        ...added,
        ...next.tiles.slice(tiling.tiles.length).map(({ name }) => name),
      ]),
    );
    change(next);
  }
  function close(tile: Tile) {
    const rectangle = drawn.rectangles[tile.name];
    // Without motion no animation ends, so nothing would take the leaving tile away.
    if (rectangle && !matchMedia("(prefers-reduced-motion: reduce)").matches)
      setLeaving([
        ...leaving.filter((each) => each.tile.name !== tile.name),
        { tile, rectangle },
      ]);
    change(closeTile(tiling, tile.name, drawn));
  }

  const menus: readonly { name: string; entries: MenuEntries }[] = [
    {
      name: "View",
      entries: [
        ...kindNames
          .filter((kind) => kinds[kind].limit === 1)
          .map((kind) => {
            const shown = tiling.tiles.find((tile) => tile.kind === kind);
            return {
              name: kind,
              checked: shown !== undefined,
              disabled: shown === undefined && !mayAdd(tiling, kind),
              run: () => (shown ? close(shown) : add(kind)),
            };
          }),
        { separator: "add" },
        ...kindNames
          .filter((kind) => kinds[kind].limit !== 1)
          .map((kind) => ({
            name: `Add ${kind.charAt(0).toLowerCase()}${kind.slice(1)}`,
            disabled: !mayAdd(tiling, kind),
            run: () => add(kind),
          })),
      ],
    },
    {
      name: "Layout",
      entries: [
        {
          name: "Automatic",
          checked: tiling.layout === "Automatic",
          disabled: false,
          run: () => change(layOutAutomatically(tiling)),
        },
      ],
    },
  ];
  const count = tiling.tiles.length;

  return (
    <main className={pageClass}>
      <div className={row} ref={menuRow}>
        {menus.map(({ name, entries }) => (
          <div className={group} key={name}>
            <button
              type="button"
              className={title}
              aria-haspopup="menu"
              aria-expanded={openMenu === name}
              onClick={() => setOpenMenu(openMenu === name ? undefined : name)}
              onPointerMove={() => {
                if (openMenu !== undefined && openMenu !== name)
                  setOpenMenu(name);
              }}
            >
              {name}
            </button>
            {openMenu === name && (
              <Menu
                name={name}
                entries={entries}
                placement={{ titles: menuRow }}
                onClose={(reason) => {
                  if (reason === "dismiss")
                    menuRow.current
                      ?.querySelector<HTMLButtonElement>(
                        '[aria-expanded="true"]',
                      )
                      ?.focus();
                  setOpenMenu(undefined);
                }}
              />
            )}
          </div>
        ))}
        <output className={status}>
          {tiling.layout} · {count} {count === 1 ? "tile" : "tiles"}
        </output>
      </div>
      <div className={areaClass}>
        <div
          ref={layer}
          className={gliding ? `${layerClass} ${glidingClass}` : layerClass}
          style={{
            minWidth: drawn.needs.width,
            minHeight: drawn.needs.height,
          }}
        >
          {count === 0 && (
            <p className={empty}>No tile is open. The View menu adds one.</p>
          )}
          {page &&
            tiling.tiles.map((tile) => {
              const rectangle = drawn.rectangles[tile.name];
              return (
                rectangle && (
                  <section
                    key={tile.name}
                    aria-label={tile.name}
                    className={
                      added.has(tile.name)
                        ? `${tileClass} ${addedClass}`
                        : tileClass
                    }
                    style={box(rectangle)}
                  >
                    {face(tile)}
                    <button
                      type="button"
                      className={closeClass}
                      aria-label={`Close ${tile.name}`}
                      onClick={() => close(tile)}
                    >
                      <X />
                    </button>
                  </section>
                )
              );
            })}
          {leaving.map((ghost) => (
            <div
              key={ghost.tile.name}
              aria-hidden="true"
              className={`${tileClass} ${leavingClass}`}
              style={box(ghost.rectangle)}
              onAnimationEnd={() =>
                setLeaving((ghosts) => ghosts.filter((each) => each !== ghost))
              }
            >
              {face(ghost.tile)}
            </div>
          ))}
          {page &&
            drawn.gaps.map((gap) => {
              const along = gap.direction === "row" ? "clientX" : "clientY";
              return (
                <hr
                  key={`${gap.split.join()}:${gap.after}`}
                  aria-orientation={
                    gap.direction === "row" ? "vertical" : "horizontal"
                  }
                  title="Drag to resize. Double-click to even out."
                  className={gapClass}
                  style={box(gap)}
                  onPointerDown={(press) => {
                    if (press.button !== 0) return;
                    setGliding(false);
                    const from = press[along];
                    // A tile at its minimum size stops the gap, so the pointer leaves the gap
                    // during a drag. The window hears it everywhere and keeps the cursor.
                    const drag = new AbortController();
                    const during = { signal: drag.signal };
                    const { style } = document.body;
                    const end = () => {
                      drag.abort();
                      style.cursor = "";
                    };
                    style.cursor = getComputedStyle(press.currentTarget).cursor;
                    window.addEventListener(
                      "pointermove",
                      (move) =>
                        onChange(resizeAtGap(tiling, gap, move[along] - from)),
                      during,
                    );
                    window.addEventListener("pointerup", end, during);
                    window.addEventListener("pointercancel", end, during);
                  }}
                  onDoubleClick={() => change(evenOut(tiling, gap))}
                />
              );
            })}
        </div>
      </div>
    </main>
  );
}
