#!/usr/bin/env python3
"""AutoApply's CAPTCHA helper (Linux): a Chrome native messaging host that, for the moment AutoApply switches to a tab
with a CAPTCHA, blocks input and puts the mouse on the CAPTCHA.
Requests and replies as in takeover.cs. X11 only: Wayland lets no app move the mouse or hold input, so there it does
nothing and the tab just comes forward."""
import ctypes
import json
import os
import signal
import struct
import sys
import time

WAYLAND = os.environ.get("XDG_SESSION_TYPE") == "wayland" or "WAYLAND_DISPLAY" in os.environ
BROWSER = (b"chrom", b"edge", b"brave")
Long, Int, Ptr = ctypes.c_long, ctypes.c_int, ctypes.c_void_p


class ClientMessage(ctypes.Structure):
    _fields_ = [
        ("type", Int), ("serial", ctypes.c_ulong), ("send_event", Int), ("display", Ptr),
        ("window", Long), ("message_type", Long), ("format", Int), ("data", Long * 5),
    ]


class Event(ctypes.Union):
    _fields_ = [("client", ClientMessage), ("pad", Long * 24)]


class X11:
    def __init__(self):
        self.x = ctypes.CDLL("libX11.so.6")
        self.x.XOpenDisplay.restype = Ptr
        self.d = Ptr(self.x.XOpenDisplay(None))
        if not self.d:
            raise OSError("no display")
        self.x.XDefaultRootWindow.restype = Long
        self.x.XInternAtom.restype = Long
        # A window can close between being listed and read: ignore the error instead of exiting.
        self.on_error = ctypes.CFUNCTYPE(Int, Ptr, Ptr)(lambda d, e: 0)
        self.x.XSetErrorHandler(self.on_error)
        self.root = Long(self.x.XDefaultRootWindow(self.d))
        self.front = 0
        self.target = None

    def atom(self, name):
        return Long(self.x.XInternAtom(self.d, name, 0))

    def prop(self, window, name):
        """A window's property: numbers, or bytes for text."""
        kind, fmt, n, more, data = Long(), Int(), ctypes.c_ulong(), ctypes.c_ulong(), Ptr()
        self.x.XGetWindowProperty(
            self.d, Long(window), self.atom(name), Long(0), Long(1024), 0, Long(0),
            ctypes.byref(kind), ctypes.byref(fmt), ctypes.byref(n), ctypes.byref(more), ctypes.byref(data),
        )
        if not data:
            return []
        kindof = Long if fmt.value == 32 else ctypes.c_char
        value = ctypes.cast(data, ctypes.POINTER(kindof * n.value)).contents
        value = list(value) if fmt.value == 32 else value.raw
        self.x.XFree(data)
        return value

    def active(self):
        return (self.prop(self.root.value, b"_NET_ACTIVE_WINDOW") or [0])[0]

    def activate(self, window):
        e = Event()
        # Source 2 (a pager): window managers bring the window forward without asking the user.
        e.client = ClientMessage(33, 0, 1, self.d, window, self.atom(b"_NET_ACTIVE_WINDOW").value, 32, (Long * 5)(2))
        self.x.XSendEvent(self.d, self.root, 0, Long(0x180000), ctypes.byref(e))
        self.x.XSync(self.d, 0)

    def hold(self):
        front = self.active()
        if front and self.atom(b"_NET_WM_STATE_FULLSCREEN").value in self.prop(front, b"_NET_WM_STATE"):
            return "fullscreen"
        self.front = self.front or front
        signal.alarm(2)  # ends this program, and with it the block, whatever happens
        end = time.time() + 0.8
        # An open menu or a drag holds them itself: again until it lets go.
        while self.x.XGrabPointer(self.d, self.root, 0, 0, 1, 1, Long(0), Long(0), Long(0)) or self.x.XGrabKeyboard(
            self.d, self.root, 0, 1, 1, Long(0)
        ):
            if time.time() > end:
                self.release()
                return "blocked"
            time.sleep(0.01)
        self.x.XSync(self.d, 0)

    def release(self):
        self.x.XUngrabKeyboard(self.d, Long(0))
        self.x.XUngrabPointer(self.d, Long(0))
        self.x.XSync(self.d, 0)
        signal.alarm(0)
        self.target = None

    def click(self):
        """Unblocks, then left-clicks where "point" aimed, once the browser window there is in front."""
        target, end = self.target, time.time() + 0.3
        while target and self.active() != target[0] and time.time() < end:
            time.sleep(0.01)
        ready = target and self.active() == target[0]
        self.release()  # the grab would take the click
        if not ready:
            return "blocked" if target else "expired"
        try:
            xtst = ctypes.CDLL("libXtst.so.6")
        except OSError:
            return "unsupported"
        # The grab doesn't stop the pointer from moving: put it back first.
        xtst.XTestFakeMotionEvent(self.d, -1, target[1], target[2], Long(0))
        xtst.XTestFakeButtonEvent(self.d, 1, 1, Long(0))
        xtst.XTestFakeButtonEvent(self.d, 1, 0, Long(0))
        self.x.XSync(self.d, 0)

    def point(self, x, y, w, h, sx, sy):
        self.target = None
        self.x.XWarpPointer(self.d, Long(0), self.root, 0, 0, 0, 0, Int(round(sx)), Int(round(sy)))
        self.x.XSync(self.d, 0)
        # The browser's own request to come forward is often refused: ask for the frontmost browser window there.
        for window in reversed(self.prop(self.root.value, b"_NET_CLIENT_LIST_STACKING")):
            name = bytes(self.prop(window, b"WM_CLASS") or b"").lower()
            if any(b in name for b in BROWSER) and self.inside(window, sx, sy):
                self.target = (window, int(round(sx)), int(round(sy)))
                if window != self.active():
                    self.activate(window)
                return

    def inside(self, window, px, py):
        root, child = Long(), Long()
        x, y, w, h, b, depth, left, top = (Int() for _ in range(8))
        refs = [ctypes.byref(v) for v in (root, x, y, w, h, b, depth)]
        if not self.x.XGetGeometry(self.d, Long(window), *refs):
            return False
        self.x.XTranslateCoordinates(
            self.d, Long(window), self.root, 0, 0, ctypes.byref(left), ctypes.byref(top), ctypes.byref(child)
        )
        return left.value <= px < left.value + w.value and top.value <= py < top.value + h.value

    def back(self):
        if self.front and self.front != self.active():
            self.activate(self.front)


def read(n):
    data = sys.stdin.buffer.read(n)
    if len(data) < n:
        sys.exit(0)  # the browser hung up
    return data


host = None if WAYLAND else X11()
while True:
    name, *args = json.loads(read(struct.unpack("=I", read(4))[0]))
    known = name in ("hold", "point", "click", "release", "back")
    why = (host and getattr(host, name)(*args)) if known else "unknown"
    reply = json.dumps({"ok": False, "why": why} if why else {"ok": True, **({"wayland": True} if WAYLAND else {})})
    sys.stdout.buffer.write(struct.pack("=I", len(reply)) + reply.encode())
    sys.stdout.buffer.flush()
