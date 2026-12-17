"""
Simple PDF STEP Viewer launcher.

Serves this folder on http://127.0.0.1:47321 (local only) and opens it in an
Edge "app" window (no browser tabs/address bar). The server stops by itself
a few seconds after the last viewer window is closed.

Usage:  SimplePdfStepViewer.exe       (the packaged release), or
        pythonw launcher.py          (or double-click "Simple PDF STEP Viewer.cmd")
        python launcher.py --browser  (open in the default browser instead)
        python launcher.py --no-open  (only start the server)
        python launcher.py --port N   (use another port; review marks are kept per port)
"""
import http.server
import os
import select
import shutil
import subprocess
import sys
import threading
import time
import urllib.parse
import urllib.request
import webbrowser

HOST = "127.0.0.1"
# Fixed port so the browser keeps your review marks (they are stored per address).
PORT = 47321
if "--port" in sys.argv:
    PORT = int(sys.argv[sys.argv.index("--port") + 1])
# When packaged with PyInstaller the app files are unpacked into sys._MEIPASS.
ROOT = getattr(sys, "_MEIPASS", None) or os.path.dirname(os.path.abspath(__file__))
URL = f"http://{HOST}:{PORT}/"
IDLE_SHUTDOWN_SECONDS = 150   # no ping from any window for this long -> exit
STARTUP_GRACE_SECONDS = 90    # time allowed for the first window to appear
CLOSE_GRACE_SECONDS = 5       # after the last window closes (time for a reload to come back)

last_ping = time.time()
got_ping = False
windows = {}                  # open viewer windows: id -> last ping time
last_close = 0.0
wake_until = 0.0
live = 0                      # open /__live connections, one per viewer window
last_live_end = 0.0           # when the last of them closed (0: never had one)
lock = threading.Lock()


def window_id(path):
    q = urllib.parse.urlparse(path).query
    return (urllib.parse.parse_qs(q).get("id") or [""])[0][:64]


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript",
        ".mjs": "text/javascript",
        ".wasm": "application/wasm",
        ".css": "text/css",
        ".svg": "image/svg+xml",
        ".png": "image/png",
        ".ico": "image/x-icon",
        ".webmanifest": "application/manifest+json",
        ".bcmap": "application/octet-stream",
        ".pfb": "application/octet-stream",
        ".ttf": "font/ttf",
    }

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def do_GET(self):
        global last_ping, got_ping
        if self.path.startswith("/__ping"):
            with lock:
                last_ping = time.time()
                got_ping = True
                wid = window_id(self.path)
                if wid:
                    windows[wid] = last_ping
            self.send_response(204)
            self.send_header("X-Simple-PDF-STEP-Viewer", "1")
            self.end_headers()
            return
        if self.path.startswith("/__live"):
            self.serve_live()
            return
        super().do_GET()

    def serve_live(self):
        # Each window keeps this request open (EventSource). It stays open while the window
        # exists, even when Edge pauses the timers of a window in the background, so the
        # server never mistakes a hidden window for a closed one. It closes with the window.
        global live, last_live_end
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        with lock:
            live += 1
        try:
            self.wfile.write(b"retry: 2000\n\n")
            self.wfile.flush()
            sock = self.connection
            while True:
                readable, _, _ = select.select([sock], [], [], 20)
                if readable:
                    if not sock.recv(1024):
                        break  # the window closed (or reloaded) the connection
                else:
                    self.wfile.write(b": keep-alive\n\n")
                    self.wfile.flush()
        except OSError:
            pass
        finally:
            with lock:
                live -= 1
                if live == 0:
                    last_live_end = time.time()
            self.close_connection = True

    def do_POST(self):
        # A window is closing (sent with navigator.sendBeacon on pagehide).
        global last_close
        if self.path.startswith("/__bye"):
            with lock:
                windows.pop(window_id(self.path), None)
                last_close = time.time()
            self.send_response(204)
            self.end_headers()
            return
        self.send_error(405)

    def end_headers(self):
        # App files change rarely, but avoid stale copies after an update.
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def log_message(self, *args):
        pass


def already_running():
    try:
        with urllib.request.urlopen(URL + "__ping", timeout=1) as r:
            return r.headers.get("X-Simple-PDF-STEP-Viewer") == "1"
    except Exception:
        return False


def find_edge():
    candidates = [
        shutil.which("msedge"),
        os.path.expandvars(r"%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"),
        os.path.expandvars(r"%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"),
        os.path.expandvars(r"%LocalAppData%\Microsoft\Edge\Application\msedge.exe"),
    ]
    return next((c for c in candidates if c and os.path.isfile(c)), None)


def open_window(use_browser=False):
    edge = None if use_browser else find_edge()
    if edge:
        subprocess.Popen([edge, f"--app={URL}", "--window-size=1500,950"])
    else:
        webbrowser.open(URL)


SLEEP_GAP_SECONDS = 10        # the 1-second watchdog tick took this long: the PC was asleep
WAKE_GRACE_SECONDS = 60       # after waking, time for the windows to check in again


def should_stop(now, started, last_tick):
    """One watchdog check (called about once a second). Returns True when the server should quit."""
    global last_ping, last_close, wake_until
    with lock:
        if now - last_tick > SLEEP_GAP_SECONDS:
            # The PC was asleep (or hibernating): the windows could not ping meanwhile.
            # Treat them as still open and give them time to check in again.
            wake_until = now + WAKE_GRACE_SECONDS
            for wid in windows:
                windows[wid] = now
            if got_ping:
                last_ping = now
        if now < wake_until:
            return False
        if live:
            return False  # a window is open
        if last_live_end:
            # Every window's connection is gone. Quit quickly when the window said goodbye
            # (closed normally; a reload reconnects within a second), else after a while.
            quiet = now - max(last_live_end, last_ping, last_close)
            said_bye = last_close >= last_live_end - 5
            return quiet > (CLOSE_GRACE_SECONDS if said_bye else IDLE_SHUTDOWN_SECONDS)
        # Windows from older versions without the live connection: go by their pings.
        for wid, seen in list(windows.items()):
            if now - seen > IDLE_SHUTDOWN_SECONDS:  # a window that crashed without saying goodbye
                del windows[wid]
        # Last window closed (and no reload came back): quit, so the exe can be replaced or rerun.
        if got_ping and not windows and last_close and now - max(last_close, last_ping) > CLOSE_GRACE_SECONDS:
            return True
        if got_ping and now - last_ping > IDLE_SHUTDOWN_SECONDS:
            return True
        if not got_ping and now - started > STARTUP_GRACE_SECONDS:
            return True
    return False


def watchdog(server):
    started = last_tick = time.time()
    while True:
        time.sleep(1)
        now = time.time()
        if should_stop(now, started, last_tick):
            break
        if now - last_tick > SLEEP_GAP_SECONDS:
            started += now - last_tick  # don't count sleep against the startup grace either
        last_tick = now
    server.shutdown()


def main():
    use_browser = "--browser" in sys.argv
    no_open = "--no-open" in sys.argv
    if already_running():
        if not no_open:
            open_window(use_browser)
        return
    server = http.server.ThreadingHTTPServer((HOST, PORT), Handler)
    threading.Thread(target=watchdog, args=(server,), daemon=True).start()
    if not no_open:
        open_window(use_browser)
    server.serve_forever()


if __name__ == "__main__":
    main()
