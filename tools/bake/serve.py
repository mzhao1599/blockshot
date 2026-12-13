#!/usr/bin/env python3
"""Static server for the repo (no-store, for cold-load tests) that also takes bake results.

Usage: python3 tools/bake/serve.py [port]   then open http://localhost:<port>/tools/bake/bake.html
POST /bake/depth?id=<gallery id>&w=<w>&h=<h> with w*h raw grey bytes -> gallery/<id>-depth.png
"""
import sys, re, pathlib, http.server, urllib.parse
from PIL import Image

ROOT = pathlib.Path(__file__).resolve().parents[2]

class H(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **k): super().__init__(*a, directory=str(ROOT), **k)
    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()
    def do_POST(self):
        u = urllib.parse.urlparse(self.path); q = dict(urllib.parse.parse_qsl(u.query))
        gid, w, h = q.get('id', ''), int(q.get('w', 0)), int(q.get('h', 0))
        body = self.rfile.read(int(self.headers.get('Content-Length', 0)))
        if u.path != '/bake/depth' or not re.fullmatch(r'[a-z0-9-]{1,40}', gid) or not (0 < w <= 1024 and 0 < h <= 1024) or len(body) != w * h:
            self.send_error(400); return
        out = ROOT / 'gallery' / f'{gid}-depth.png'
        Image.frombytes('L', (w, h), body).save(out, optimize=True)
        self.send_response(200); self.end_headers(); self.wfile.write(str(out.stat().st_size).encode())
    def log_message(self, fmt, *a): sys.stderr.write(fmt % a + '\n')

if __name__ == '__main__':
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8812
    http.server.ThreadingHTTPServer(('127.0.0.1', port), H).serve_forever()
