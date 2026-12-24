"""Send real pointer input to the end-to-end runner's virtual display."""

import ctypes
import sys
import time


# DOM pointer events cannot put a tile under the pointer for its style, make a double or middle
# click, or reach an element that captured the pointer.
display_library = ctypes.CDLL("libX11.so.6")
input_library = ctypes.CDLL("libXtst.so.6")
display_library.XOpenDisplay.restype = ctypes.c_void_p
display = ctypes.c_void_p(display_library.XOpenDisplay(None))
if not display:
    sys.exit("Could not open the virtual display")


display_library.XDefaultRootWindow.restype = ctypes.c_ulong
display_library.XInternAtom.restype = ctypes.c_ulong
root = ctypes.c_ulong(display_library.XDefaultRootWindow(display))
window_type = ctypes.c_ulong(
    display_library.XInternAtom(display, b"_NET_WM_WINDOW_TYPE", False)
)
tooltip = display_library.XInternAtom(display, b"_NET_WM_WINDOW_TYPE_TOOLTIP", False)


# A tooltip can go away between the two questions below. Xlib would end this process then.
ignore_error = ctypes.CFUNCTYPE(ctypes.c_int, ctypes.c_void_p, ctypes.c_void_p)(lambda *_: 0)
display_library.XSetErrorHandler(ignore_error)


def tooltip_under_pointer():
    """Whether the top window at the pointer is a tooltip."""
    top = ctypes.c_ulong()
    ignored = [ctypes.c_ulong(), *(ctypes.c_int() for _ in range(4)), ctypes.c_uint()]
    display_library.XQueryPointer(
        display, root, ctypes.byref(ignored[0]), ctypes.byref(top), *map(ctypes.byref, ignored[1:])
    )
    if not top.value:
        return False
    kind, count, left = ctypes.c_ulong(), ctypes.c_ulong(), ctypes.c_ulong()
    layout = ctypes.c_int()
    value = ctypes.POINTER(ctypes.c_ulong)()
    display_library.XGetWindowProperty(
        display, top, window_type, 0, 1, False, 0, ctypes.byref(kind), ctypes.byref(layout),
        ctypes.byref(count), ctypes.byref(left), ctypes.byref(value),
    )
    if not count.value:
        return False
    found = value[0] == tooltip
    display_library.XFree(value)
    return found


def leave_tooltip():
    # A player's hand crosses the screen, and that hides a tooltip. The pointer here jumps, so it
    # can land on the tooltip of the place before, and that window would swallow the press.
    for step in range(100):
        if not tooltip_under_pointer():
            return
        input_library.XTestFakeRelativeMotionEvent(display, -1 if step % 2 else 1, 0, 0)
        display_library.XSync(display, False)
        time.sleep(0.02)
    sys.exit("A tooltip still covers the pointer")


def button(number, pressed):
    input_library.XTestFakeButtonEvent(display, int(number), pressed, 0)


# Steps: `move X Y` in screen pixels, `press BUTTON`, `release BUTTON`, `click BUTTON TIMES`.
# A pressed button stays down after this process ends, until a later run releases it.
steps = iter(sys.argv[1:])
try:
    for step in steps:
        if step == "move":
            x, y = int(next(steps)), int(next(steps))
            input_library.XTestFakeMotionEvent(display, -1, x, y, 0)
        elif step == "press":
            leave_tooltip()
            button(next(steps), True)
        elif step == "release":
            button(next(steps), False)
        elif step == "click":
            number, times = next(steps), int(next(steps))
            leave_tooltip()
            for _ in range(times):
                button(number, True)
                button(number, False)
        else:
            sys.exit(f"Unknown pointer step: {step}")
finally:
    display_library.XCloseDisplay(display)
