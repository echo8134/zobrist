import { X } from "lucide-react";
import { useLayoutEffect, useState } from "react";
import type { Tiles } from "../board/BoardPage";
import { FaceShown } from "../component";
import styles from "./TileLayer.module.css";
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
  startTiling,
  type Tile,
  type TileKind,
  type Tiling,
} from "./tiles";

const {
  area: areaClass,
  layer: layerClass,
  gliding: glidingClass,
  empty,
  tile: tileClass,
  added: addedClass,
  leaving: leavingClass,
  name: nameClass,
  controls: controlsClass,
  gap: gapClass,
} = styles;

const kindNames = Object.keys(kinds) as TileKind[];
const none: ReadonlySet<string> = new Set();

const box = ({ x, y, width, height }: Rectangle) => ({
  left: x,
  top: y,
  width,
  height,
});

/**
 * The tiles of the board tabs: which tiles are open, their layout, and whether a board tab
 * shows them. It is one state for all board tabs while the app runs. The board page gets the
 * menu entries of the tiles and one function that draws them around its content.
 */
export function useTiles(): Tiles {
  const [shown, setShown] = useState(false);
  const [tiling, setTiling] = useState(startTiling);
  const [layer, setLayer] = useState<HTMLDivElement | null>(null);
  const [page, setPage] = useState<{
    width: number;
    height: number;
    gap: number;
  }>();
  const [gliding, setGliding] = useState(false);
  const [added, setAdded] = useState(none);
  const [leaving, setLeaving] = useState<
    readonly { tile: Tile; rectangle: Rectangle }[]
  >([]);

  useLayoutEffect(() => {
    const area = layer?.parentElement;
    if (!layer || !area) return;
    // The tiles of a layer that is shown again were open before, so none of them fades or glides.
    setGliding(false);
    setAdded(none);
    setLeaving([]);
    const gap = Number.parseFloat(
      getComputedStyle(layer).getPropertyValue("--tile-gap"),
    );
    const measure = () => {
      const { clientWidth: width, clientHeight: height } = layer;
      // A layer that a mode hides has no size. The tiles keep their places for the time after it.
      if (width === 0 && height === 0) return;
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
    sizes.observe(layer);
    sizes.observe(area, { box: "border-box" });
    return () => sizes.disconnect();
  }, [layer]);

  const drawn = arrange(
    tiling,
    page ?? { width: 0, height: 0 },
    page?.gap ?? 0,
  );
  function change(next: Tiling) {
    setGliding(true);
    setTiling(next);
  }
  function add(kind: TileKind) {
    const next = addTile(tiling, kind, drawn);
    const names = next.tiles.slice(tiling.tiles.length).map(({ name }) => name);
    setAdded(new Set([...added, ...names]));
    // A tile that opens again while it fades out is the same tile, so its face goes on.
    setLeaving(leaving.filter(({ tile }) => !names.includes(tile.name)));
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

  const count = tiling.tiles.length;
  // A closed tile stays the same element while it fades out, so its face lives until the end
  // of the fade and no second face starts beside it.
  const drawnTiles = [
    ...tiling.tiles.map((tile) => ({
      tile,
      rectangle: drawn.rectangles[tile.name],
      leaves: false,
    })),
    ...leaving.map((ghost) => ({ ...ghost, leaves: true })),
  ];

  return {
    shown,
    toggle: () => setShown(!shown),
    view: [
      ...kindNames
        .filter((kind) => kinds[kind].limit === 1)
        .map((kind) => {
          const open = tiling.tiles.find((tile) => tile.kind === kind);
          return {
            name: kind,
            checked: open !== undefined,
            disabled: open === undefined && !mayAdd(tiling, kind),
            run: () => (open ? close(open) : add(kind)),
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
    layout: [
      {
        name: "Automatic",
        checked: tiling.layout === "Automatic",
        disabled: false,
        run: () => change(layOutAutomatically(tiling)),
      },
    ],
    status: `${tiling.layout} · ${count} ${count === 1 ? "tile" : "tiles"}`,
    layer: (contents, hidden) => (
      <div className={areaClass} hidden={hidden}>
        <div
          ref={setLayer}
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
            drawnTiles.map(
              ({ tile, rectangle, leaves }) =>
                rectangle && (
                  <section
                    key={tile.name}
                    aria-label={leaves ? undefined : tile.name}
                    aria-hidden={leaves || undefined}
                    inert={leaves}
                    className={
                      leaves
                        ? `${tileClass} ${leavingClass}`
                        : added.has(tile.name)
                          ? `${tileClass} ${addedClass}`
                          : tileClass
                    }
                    style={box(rectangle)}
                    onAnimationEnd={({ target, currentTarget }) => {
                      // An animation of the face ends here too.
                      if (target !== currentTarget) return;
                      if (leaves)
                        setLeaving((ghosts) =>
                          ghosts.filter((ghost) => ghost.tile !== tile),
                        );
                      // A tile that a mode hides and shows again must not fade in again.
                      else
                        setAdded(
                          (names) =>
                            new Set(
                              [...names].filter((name) => name !== tile.name),
                            ),
                        );
                    }}
                  >
                    <FaceShown value={!leaves}>
                      {/* A kind without content shows the name of its tile. */}
                      {contents[tile.kind]?.content ?? (
                        <p className={nameClass}>{tile.name}</p>
                      )}
                    </FaceShown>
                    <div className={controlsClass}>
                      {contents[tile.kind]?.controls.map(
                        ({ name, icon: Icon, run }) => (
                          <button
                            key={name}
                            type="button"
                            aria-label={name}
                            onClick={run}
                          >
                            <Icon />
                          </button>
                        ),
                      )}
                      <button
                        type="button"
                        aria-label={`Close ${tile.name}`}
                        onClick={() => close(tile)}
                      >
                        <X />
                      </button>
                    </div>
                  </section>
                ),
            )}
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
                        setTiling(resizeAtGap(tiling, gap, move[along] - from)),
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
    ),
  };
}
