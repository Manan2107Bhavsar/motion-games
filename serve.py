"""Local static server for the Motion Games app (Python standard library only).

    python serve.py            # serves on http://localhost:8765 and opens the browser
    python serve.py --no-browser
    python serve.py --port 9000

Why not `python -m http.server`? On Windows the registry often maps .js/.mjs/.wasm to the
wrong MIME types, which breaks ES modules and WebAssembly. This server sets them explicitly.
It binds to 127.0.0.1 only: localhost is a "secure context", so the browser allows the camera.
"""
import argparse
import functools
import http.server
import socket
import sys
import urllib.request
import webbrowser
from pathlib import Path

ROOT = Path(__file__).resolve().parent

MIME = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json",
    ".wasm": "application/wasm",
    ".task": "application/octet-stream",
    ".tflite": "application/octet-stream",
    ".png": "image/png",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
    ".md": "text/plain; charset=utf-8",
}


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, **MIME}

    def end_headers(self):
        # Always revalidate so edits show up on reload (unchanged files still get a fast 304).
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def log_message(self, fmt, *args):
        # Keep the console quiet except for errors.
        if args and str(args[1]).startswith(("4", "5")):
            super().log_message(fmt, *args)


def already_running(url: str) -> bool:
    try:
        with urllib.request.urlopen(url, timeout=1) as r:
            return r.status == 200
    except Exception:
        return False


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--no-browser", action="store_true")
    args = ap.parse_args()
    url = f"http://localhost:{args.port}/"

    handler = functools.partial(Handler, directory=str(ROOT))
    try:
        httpd = http.server.ThreadingHTTPServer(("127.0.0.1", args.port), handler)
    except OSError:
        if already_running(url):
            print(f"Server already running at {url} - opening the browser.")
            if not args.no_browser:
                webbrowser.open(url)
            return
        sys.exit(f"Port {args.port} is in use by another program. Try: python serve.py --port 8766")

    print(f"Motion Games running at {url}")
    print("Leave this window open while playing. Press Ctrl+C to stop.")
    if not args.no_browser:
        webbrowser.open(url)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")


if __name__ == "__main__":
    main()
