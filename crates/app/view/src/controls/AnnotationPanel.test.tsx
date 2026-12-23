import {
  type EffectCallback,
  type ReactElement,
  useLayoutEffect,
  useRef,
} from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, test, vi } from "vitest";
import type { GamePicture } from "../generated/GamePicture";
import { AnnotationPanel } from "./AnnotationPanel";

vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  return {
    ...react,
    useRef: vi.fn(react.useRef),
    useLayoutEffect: vi.fn(react.useLayoutEffect),
  };
});

afterEach(() => {
  vi.resetAllMocks();
});

function at(place: number[], comment: string) {
  return {
    place,
    comment,
    moveSymbol: null,
    positionSymbol: null,
  } as GamePicture;
}

type Field = { value: string };
type FieldProps = {
  ref: { current: unknown };
  onBlur: (event: { currentTarget: Field }) => void;
  onKeyDown: (event: {
    key: string;
    ctrlKey: boolean;
    shiftKey: boolean;
    currentTarget: Field;
    preventDefault: () => void;
  }) => void;
};

/** The panel as a browser keeps it: its refs live across pictures and its field holds the typed text. */
function openPanel(
  onAnnotate: Parameters<typeof AnnotationPanel>[0]["onAnnotate"],
) {
  const field: Field = { value: "" };
  const refs: { current: unknown }[] = [];
  let shown: GamePicture | undefined;
  let props: FieldProps | undefined;
  return {
    field,
    show(picture: GamePicture) {
      let next = 0;
      vi.mocked(useRef).mockImplementation((initial: unknown) => {
        const ref = refs[next] ?? { current: initial };
        refs[next] = ref;
        next += 1;
        return ref;
      });
      const effects: EffectCallback[] = [];
      vi.mocked(useLayoutEffect).mockImplementation((effect) => {
        effects.push(effect);
      });
      const panel = AnnotationPanel({
        picture,
        onAnnotate,
        commentOnly: true,
      }) as ReactElement<{ children: [ReactElement<FieldProps>, unknown] }>;
      props = panel.props.children[0].props;
      props.ref.current = field;
      if (picture !== shown) for (const effect of effects) effect();
      shown = picture;
    },
    blur: () => props?.onBlur({ currentTarget: field }),
    pressCtrlEnter: () =>
      props?.onKeyDown({
        key: "Enter",
        ctrlKey: true,
        shiftKey: false,
        currentTarget: field,
        preventDefault: vi.fn(),
      }),
  };
}

const petrov = [0, 0, 0, 1];
const answered = () => new Promise((resolve) => setTimeout(resolve));

test("a comment goes out once while its answer is slow, and the field then follows the board", () => {
  const onAnnotate = vi.fn(() => new Promise<GamePicture | null>(() => {}));
  const panel = openPanel(onAnnotate);
  panel.show(at(petrov, ""));
  panel.field.value = "Petrov";
  panel.blur();
  panel.pressCtrlEnter();
  panel.blur();
  expect(onAnnotate.mock.calls).toEqual([
    [{ type: "SetComment", text: "Petrov" }],
  ]);

  panel.show(at(petrov, "Petrov"));
  expect(panel.field.value).toBe("Petrov");
  panel.blur();
  panel.show(at([0, 0, 0, 0], "Main line"));
  expect(panel.field.value).toBe("Main line");
  panel.blur();
  panel.show(at(petrov, "Petrov"));
  expect(panel.field.value).toBe("Petrov");
  expect(onAnnotate).toHaveBeenCalledOnce();
});

test("text typed while the answer is on its way stays in the field and goes out on the next blur", () => {
  const onAnnotate = vi.fn(() => new Promise<GamePicture | null>(() => {}));
  const panel = openPanel(onAnnotate);
  panel.show(at(petrov, ""));
  panel.field.value = "Petrov";
  panel.pressCtrlEnter();
  panel.field.value = "Petrov Defense";

  panel.show(at(petrov, "Petrov"));
  expect(panel.field.value).toBe("Petrov Defense");
  panel.blur();
  expect(onAnnotate.mock.calls).toEqual([
    [{ type: "SetComment", text: "Petrov" }],
    [{ type: "SetComment", text: "Petrov Defense" }],
  ]);
});

test.each([
  ["the game took no edit", () => Promise.resolve(null)],
  ["the edit failed", () => Promise.reject(new Error("offline"))],
])(
  "a comment stays in the field and goes out again when %s",
  async (_, answer) => {
    const onAnnotate = vi.fn<() => Promise<GamePicture | null>>(answer);
    const panel = openPanel(onAnnotate);
    panel.show(at(petrov, ""));
    panel.field.value = "Petrov";
    panel.blur();
    await answered();

    panel.show(at(petrov, ""));
    expect(panel.field.value).toBe("Petrov");
    panel.blur();
    expect(onAnnotate.mock.calls).toEqual([
      [{ type: "SetComment", text: "Petrov" }],
      [{ type: "SetComment", text: "Petrov" }],
    ]);
  },
);

test("a comment-only panel leaves out the symbols of the desktop panel", () => {
  const picture = at([0], "Best by test");
  const onAnnotate = vi.fn();
  const desktop = renderToStaticMarkup(
    <AnnotationPanel picture={picture} onAnnotate={onAnnotate} />,
  );
  expect(desktop).toContain('aria-label="Comment"');
  expect(desktop.match(/aria-pressed="false"/g)).toHaveLength(14);
  const commentOnly = renderToStaticMarkup(
    <AnnotationPanel picture={picture} onAnnotate={onAnnotate} commentOnly />,
  );
  expect(commentOnly).toContain('aria-label="Comment"');
  expect(commentOnly).not.toContain("<button");
  expect(onAnnotate).not.toHaveBeenCalled();
});
