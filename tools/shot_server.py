"""ブラウザから送られた画像をフォルダに保存する、絵の書き出し用の一時サーバー。

  python3 tools/shot_server.py <保存先のフォルダ>     # 127.0.0.1:8799

紹介ページの絵（public/img/teaser/）を写し直すときに使う。手順は CLAUDE.md の「紹介ページの絵を写し直す」。
このマシンの中だけで使う（127.0.0.1 にしか開かない）。使い終わったら止める。
"""
import re
import sys
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

OUT = Path(sys.argv[1])


class H(BaseHTTPRequestHandler):
    def do_POST(self):
        name = self.path.strip("/")
        if not re.fullmatch(r"[a-z0-9-]+\.jpg", name):
            self.send_response(400)
            self.end_headers()
            return
        data = self.rfile.read(int(self.headers.get("Content-Length", 0)))
        (OUT / name).write_bytes(data)
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        print("saved", name, len(data), flush=True)

    def log_message(self, *a):
        pass


HTTPServer(("127.0.0.1", 8799), H).serve_forever()
