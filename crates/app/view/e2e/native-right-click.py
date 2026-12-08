"""Right-click a point on the end-to-end runner's virtual display."""

import ctypes
import sys


display_library = ctypes.CDLL("libX11.so.6")
input_library = ctypes.CDLL("libXtst.so.6")
display_library.XOpenDisplay.restype = ctypes.c_void_p
display = ctypes.c_void_p(display_library.XOpenDisplay(None))
if not display:
    sys.exit("Could not open the virtual display")

x, y = map(int, sys.argv[1:])
input_library.XTestFakeMotionEvent(display, -1, x, y, 0)
input_library.XTestFakeButtonEvent(display, 3, True, 0)
input_library.XTestFakeButtonEvent(display, 3, False, 0)
display_library.XCloseDisplay(display)
