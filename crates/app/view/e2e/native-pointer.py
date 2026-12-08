"""Move the pointer to a point on the end-to-end runner's virtual display and click there."""

import ctypes
import sys


# DOM pointer events cannot put a tile under the pointer for its style or make a double click.
display_library = ctypes.CDLL("libX11.so.6")
input_library = ctypes.CDLL("libXtst.so.6")
display_library.XOpenDisplay.restype = ctypes.c_void_p
display = ctypes.c_void_p(display_library.XOpenDisplay(None))
if not display:
    sys.exit("Could not open the virtual display")

x, y, clicks = map(int, sys.argv[1:])
input_library.XTestFakeMotionEvent(display, -1, x, y, 0)
for _ in range(clicks):
    input_library.XTestFakeButtonEvent(display, 1, True, 0)
    input_library.XTestFakeButtonEvent(display, 1, False, 0)
display_library.XCloseDisplay(display)
