"""Send real pointer input to the end-to-end runner's virtual display."""

import ctypes
import sys


# DOM pointer events cannot put a tile under the pointer for its style, make a double or middle
# click, or reach an element that captured the pointer.
display_library = ctypes.CDLL("libX11.so.6")
input_library = ctypes.CDLL("libXtst.so.6")
display_library.XOpenDisplay.restype = ctypes.c_void_p
display = ctypes.c_void_p(display_library.XOpenDisplay(None))
if not display:
    sys.exit("Could not open the virtual display")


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
            button(next(steps), True)
        elif step == "release":
            button(next(steps), False)
        elif step == "click":
            number, times = next(steps), int(next(steps))
            for _ in range(times):
                button(number, True)
                button(number, False)
        else:
            sys.exit(f"Unknown pointer step: {step}")
finally:
    display_library.XCloseDisplay(display)
