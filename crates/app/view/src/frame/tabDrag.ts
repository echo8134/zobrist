import {
  type MouseEvent,
  type PointerEvent,
  useLayoutEffect,
  useRef,
} from "react";

/**
 * A press on a tab or on an entry of the icon bar that leaves its element drags it. Escape
 * and lost capture end the drag, and a press that dragged sends no click.
 */
export function useTabDrag<Subject>(
  onDrag: (subject: Subject, event: PointerEvent) => void,
  onDrop: (subject: Subject, event: PointerEvent) => void,
  onCancel: () => void,
) {
  const dragged = useRef(false);
  const dragging = useRef<{ element: Element; id: number } | undefined>(
    undefined,
  );
  useLayoutEffect(() => {
    function cancel(event: KeyboardEvent) {
      if (event.key !== "Escape" || !dragging.current) return;
      event.preventDefault();
      const { element, id } = dragging.current;
      dragged.current = true;
      if (element.hasPointerCapture(id)) element.releasePointerCapture(id);
      dragging.current = undefined;
      onCancel();
    }
    window.addEventListener("keydown", cancel, true);
    return () => window.removeEventListener("keydown", cancel, true);
  }, [onCancel]);
  return (subject: Subject) => ({
    onClickCapture(event: MouseEvent) {
      // Pointer capture sends the click back to the element even after an outside drop.
      if (dragged.current && event.detail) event.stopPropagation();
    },
    onPointerDown(event: PointerEvent) {
      dragged.current = false;
      if (event.button !== 0) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      dragging.current = { element: event.currentTarget, id: event.pointerId };
    },
    onPointerMove(event: PointerEvent) {
      if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
      if (
        !event.currentTarget.contains(
          document.elementFromPoint(event.clientX, event.clientY),
        )
      )
        dragged.current = true;
      if (dragged.current) onDrag(subject, event);
    },
    onPointerUp(event: PointerEvent) {
      if (
        dragged.current &&
        event.currentTarget.hasPointerCapture(event.pointerId)
      )
        onDrop(subject, event);
    },
    onLostPointerCapture() {
      dragging.current = undefined;
      onCancel();
    },
  });
}
