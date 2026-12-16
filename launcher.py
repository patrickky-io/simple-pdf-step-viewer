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
        super().do_GET()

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


def watchdog(server):
    start = time.time()
    while True:
        time.sleep(1)
        now = time.time()
        with lock:
            for wid, seen in list(windows.items()):
                if now - seen > IDLE_SHUTDOWN_SECONDS:  # a window that crashed without saying goodbye
                    del windows[wid]
            # Last window closed (and no reload came back): quit, so the exe can be replaced or rerun.
            if got_ping and not windows and last_close and now - max(last_close, last_ping) > CLOSE_GRACE_SECONDS:
                break
        if got_ping and now - last_ping > IDLE_SHUTDOWN_SECONDS:
            break
        if not got_ping and now - start > STARTUP_GRACE_SECONDS:
            break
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
