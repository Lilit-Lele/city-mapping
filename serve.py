"""Serve the web page locally, with browser caching turned off.

    python3 serve.py            # then open http://localhost:8000
    python3 serve.py 8080       # another port

The same as `python3 -m http.server -d web 8000`, except every file is sent with "Cache-Control: no-store".
Without that, the browser keeps old copies of app.js and of the data files (streets.json, manifest.json, ...)
and can show the old page after they change, even after a reload. Only for working on your own computer:
Cloudflare Pages sends its own caching rules.
"""
import functools
import http.server
import sys
from pathlib import Path


class NoCacheHandler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
handler = functools.partial(NoCacheHandler, directory=str(Path(__file__).parent / "web"))
print(f"Serving web/ at http://localhost:{port} (no browser caching). Ctrl+C to stop.")
http.server.ThreadingHTTPServer(("", port), handler).serve_forever()
