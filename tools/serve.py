#!/usr/bin/env python3
"""Local dev server: threaded, deep listen queue (the page loads ~30 modules at once),
no-cache on code so a reload always gets the newest files. usage: serve.py [port] [dir]"""
import sys, functools
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler

class H(SimpleHTTPRequestHandler):
    def end_headers(self):
        if self.path.split('?')[0].endswith(('.js', '.html', '/')):
            self.send_header('Cache-Control', 'no-cache')
        super().end_headers()
    def log_message(self, *a): pass

class S(ThreadingHTTPServer):
    request_queue_size = 256
    daemon_threads = True

port = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
root = sys.argv[2] if len(sys.argv) > 2 else '.'
S(('127.0.0.1', port), functools.partial(H, directory=root)).serve_forever()
