import { useEffect, useEffectEvent, useState } from "react";
import type { Response } from "../../generated/Response";
import type { Side } from "../../generated/Side";
import { ask, errorText } from "../../ipc";

type Colors = Pick<
  Extract<Response, { type: "RepertoireColors" }>,
  "white" | "black"
>;

const choices = [
  { side: "white", name: "White" },
  { side: "black", name: "Black" },
  { side: null, name: "Both colors" },
] as const satisfies readonly { side: Side | null; name: string }[];

/** The side that each game of a repertoire for both colors is trained from. */
export function useRepertoireColors(
  path: string,
  bothColors: boolean,
  refresh: number,
  report: (problem: string) => void,
) {
  const [colors, setColors] = useState<Colors>();
  const fail = useEffectEvent((cause: unknown) => report(errorText(cause)));
  useEffect(() => {
    if (!bothColors) return;
    let current = true;
    ask({ type: "RepertoireColors", path, change: null }).then(
      (answer) => {
        if (current) setColors(answer);
      },
      (cause) => {
        if (current) fail(cause);
      },
    );
    return () => {
      current = false;
    };
  }, [path, bothColors, refresh]);

  if (!bothColors || !colors) return undefined;
  const white = new Set(colors.white);
  const black = new Set(colors.black);
  const sideOf = (number: number) =>
    white.has(number) ? "white" : black.has(number) ? "black" : null;
  return {
    choices,
    sideOf,
    nameOf: (number: number) => {
      const side = sideOf(number);
      return side === null ? "Both" : side === "white" ? "White" : "Black";
    },
    choose: (numbers: number[], side: Side | null) => {
      report("");
      ask({
        type: "RepertoireColors",
        path,
        change: { numbers, side },
      }).then(setColors, (cause) => report(errorText(cause)));
    },
  };
}
