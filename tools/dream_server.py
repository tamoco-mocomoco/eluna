"""その場で新しい音素材を生成するローカルサーバー（任意）。

アプリは起動時にこのサーバーを探し、見つかれば「光をなぞって表情を変える」たびに
新しいテイクを頼む。数秒〜十数秒後、できあがった素材がその光に加わる。
サーバーがなくてもアプリは用意済みのテイクだけで動く。

  $ACESTEP_HOME/.venv/bin/python tools/dream_server.py            # 127.0.0.1:8765

  GET  /health                -> {"ok": true, "ready": bool, "busy": bool}
  POST /dream {world, role}   -> {"url": "/audio/dream/lunar/moon-12345.m4a", "seed": ..., "fit": ...}

このマシンの中だけで使う前提（127.0.0.1 にしか開かない）。
"""
import argparse
import json
import queue
import random
import sys
import threading
import time
from concurrent.futures import Future
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from analyze import analyze  # noqa: E402
from config import AUDIO_DIR, RAW_DIR  # noqa: E402
from gen_stems import MIN_FIT, render  # noqa: E402
from stem_specs import WORLDS  # noqa: E402

MAX_TRIES = 3
KEEP_FILES = 40  # 生成物はたまっていくので、古いものから消す

state = dict(runner=None, error=None)
lock = threading.Lock()
jobs: "queue.Queue[tuple[str, str, Future]]" = queue.Queue()


def worker():
    """モデルの読み込みと生成は、この 1 本のスレッドだけで行う（MLX は別スレッドから触れない）。"""
    try:
        from acestep_runner import AceStepRunner

        state["runner"] = AceStepRunner()
    except BaseException as exc:  # noqa: BLE001 - sys.exit も含めて状態に残す
        state["error"] = str(exc)
        print(f"[dream] model load failed: {exc}", flush=True)
        return
    print("[dream] ready", flush=True)
    while True:
        world_id, role, fut = jobs.get()
        try:
            fut.set_result(dream(world_id, role))
        except Exception as exc:  # noqa: BLE001
            fut.set_exception(exc)


def dream(world_id: str, role: str) -> dict:
    world = WORLDS[world_id]
    spec = world["roles"][role]
    out_dir = AUDIO_DIR / "dream" / world_id
    best = None
    t0 = time.time()
    for _ in range(MAX_TRIES):
        seed = random.randint(1000, 2**31 - 1)
        raw = RAW_DIR / "dream" / world_id / role / f"{seed}.wav"
        state["runner"].generate(
            caption=spec["caption"], keyscale=world["keyscale"], bpm=world["bpm"],
            duration=world["duration"], seed=seed, out_wav=raw,
        )
        a = analyze(raw, scale_root=world["scale_root"])
        a["seed"], a["raw"] = seed, raw
        if best is None or a["best"]["fit"] > best["best"]["fit"]:
            if best is not None:
                best["raw"].unlink(missing_ok=True)
            best = a
        else:
            raw.unlink(missing_ok=True)
        if a["best"]["fit"] >= MIN_FIT and a["quiet_ratio"] < 0.3:
            break
    # 重ねても濁らない素材だけを渡す。基準に届かなければ、何も返さない（アプリ側は何も起きないだけ）
    if best["best"]["fit"] < MIN_FIT or best["quiet_ratio"] >= 0.3:
        best["raw"].unlink(missing_ok=True)
        raise RuntimeError(
            f"{role}: {MAX_TRIES} 回生成しましたが、基準に届きませんでした "
            f"(fit={best['best']['fit']:.2f}, quiet={best['quiet_ratio']:.2f})"
        )
    name = f"{role}-{best['seed']}.m4a"
    info = render(best["raw"], out_dir / name, best["best"]["shift"], best["tuning"],
                  best["active_start"], best["active_end"])
    best["raw"].unlink(missing_ok=True)
    olds = sorted(out_dir.glob("*.m4a"), key=lambda p: p.stat().st_mtime)
    for old in olds[:-KEEP_FILES]:
        old.unlink(missing_ok=True)
    return dict(url=f"/audio/dream/{world_id}/{name}", seed=best["seed"], fit=best["best"]["fit"],
                root=best["best"]["root"], seconds=info["seconds"], took=round(time.time() - t0, 1))


class Handler(BaseHTTPRequestHandler):
    def _send(self, code: int, body: dict):
        data = json.dumps(body, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.end_headers()
        self.wfile.write(data)

    def do_OPTIONS(self):  # noqa: N802
        self._send(204, {})

    def do_GET(self):  # noqa: N802
        if self.path == "/health":
            self._send(200, dict(ok=state["error"] is None, ready=state["runner"] is not None,
                                 busy=lock.locked(), error=state["error"]))
        else:
            self._send(404, dict(error="not found"))

    def do_POST(self):  # noqa: N802
        if self.path != "/dream":
            return self._send(404, dict(error="not found"))
        try:
            body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", "0")) or 0) or b"{}")
            world_id, role = body["world"], body["role"]
            if world_id not in WORLDS or role not in WORLDS[world_id]["roles"]:
                raise KeyError(role)
        except (ValueError, KeyError, TypeError):
            return self._send(400, dict(error="world / role が正しくありません"))
        if state["runner"] is None:
            return self._send(503, dict(error="モデルを読み込み中です"))
        if not lock.acquire(blocking=False):
            return self._send(429, dict(error="ほかの生成が進行中です"))
        try:
            fut: Future = Future()
            jobs.put((world_id, role, fut))
            result = fut.result()
            print(f"[dream] {world_id}/{role} -> {result}", flush=True)
            self._send(200, result)
        except Exception as exc:  # noqa: BLE001
            print(f"[dream] failed: {exc}", flush=True)
            self._send(500, dict(error=str(exc)))
        finally:
            lock.release()

    def log_message(self, *args):  # アクセスログは出さない
        pass


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8765)
    args = ap.parse_args()
    server = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    threading.Thread(target=worker, daemon=True).start()
    print(f"[dream] http://127.0.0.1:{args.port} （モデル読み込み中…）", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
