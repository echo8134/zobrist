import { ArrowUp, Scissors, Trash2 } from "lucide-react";
import type { GamePicture } from "../generated/GamePicture";
import type { MoveSymbol } from "../generated/MoveSymbol";
import type { PositionSymbol } from "../generated/PositionSymbol";

function namedSymbols<Sign extends string>(names: Record<Sign, string>) {
  return (Object.keys(names) as Sign[]).map(
    (sign) => [sign, names[sign]] as const,
  );
}

export const symbols = {
  move: namedSymbols<MoveSymbol>({
    "!": "Good move",
    "?": "Mistake",
    "!!": "Brilliant move",
    "??": "Blunder",
    "!?": "Interesting move",
    "?!": "Dubious move",
  }),
  position: namedSymbols<PositionSymbol>({
    "=": "Equal position",
    "∞": "Unclear position",
    "⩲": "White is slightly better",
    "⩱": "Black is slightly better",
    "±": "White is better",
    "∓": "Black is better",
    "+-": "White is winning",
    "-+": "Black is winning",
  }),
};

export function variationTools(
  picture: Pick<GamePicture, "inVariation" | "hasNextMove">,
  useTool: (
    tool: "PromoteVariation" | "DeleteVariation" | "DeleteRest",
  ) => void,
  disabled = false,
) {
  return [
    {
      name: "Promote variation",
      icon: ArrowUp,
      disabled: disabled || !picture.inVariation,
      run: () => useTool("PromoteVariation"),
    },
    {
      name: "Delete variation",
      icon: Trash2,
      disabled: disabled || !picture.inVariation,
      run: () => useTool("DeleteVariation"),
    },
    {
      name: "Delete the rest",
      icon: Scissors,
      disabled: disabled || !picture.hasNextMove,
      run: () => useTool("DeleteRest"),
    },
  ];
}
