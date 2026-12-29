"""生成した絵を、アプリで重ねられる形に加工する。

アプリは光るオブジェクトを「黒地の画像をスクリーン合成で重ねる」方法で描く
（黒い部分は透け、明るい部分だけが光として乗る）。そのためここで
- 透過 PNG は黒地に置き、周りに光のにじみを足す
- 透過でない画像は丸いマスクや、葉むらの形に沿ったマスクで縁を黒へ溶かす
- 四辺が必ず真っ黒になるようにする（画像の四角い縁が見えないように）

  python3 tools/prep_sprites.py            # assets-src/img/<world>/*.png -> public/img/<world>/*.jpg
"""
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
SIZE = 640

# name: 加工の指定
#   crop    : 使う範囲 (left, top, right, bottom) を 0〜1 で
#   scale   : キャンバスに対する大きさ（残りは光のにじみの余白）
#   mask    : "alpha" 透過 PNG / "circle" 円で切り抜く
#             "foliage" 明るいかたまり（葉むら）に沿って不規則に溶かす（丸い切り口を見せない）
#   gain    : 明るさ、sat: 彩度、glow: にじみの強さ
#   squash  : 縦方向につぶす比率（泉を斜め上から見た形にする）
SPRITES = {
    "moon": dict(mask="circle", radius=0.468, scale=0.6, gain=0.95, sat=0.7, glow=0.9, soften=0.35),
    "tree": dict(mask="foliage", scale=1.0, gain=1.02, sat=1.1, glow=0.25, black=14),
    "crystal": dict(mask="alpha", crop=(0, 0, 1, 0.8), scale=0.66, gain=1.45, sat=1.25, glow=0.9),
    "flower": dict(mask="alpha", scale=0.7, gain=1.1, sat=1.0, glow=0.8),
    "mushroom": dict(mask="alpha", scale=0.7, gain=1.1, sat=1.1, glow=0.7),
    "stone": dict(mask="alpha", scale=0.72, gain=1.5, sat=1.3, glow=0.8),
    "wind": dict(mask="alpha", crop=(0.04, 0, 0.6, 1), scale=0.72, gain=1.15, sat=1.2, glow=0.7),
    "spirit": dict(mask="alpha", scale=0.74, gain=1.1, sat=1.0, glow=0.9),
}


def saturate(rgb: np.ndarray, k: float) -> np.ndarray:
    lum = rgb @ np.array([0.299, 0.587, 0.114], dtype=np.float32)
    return np.clip(lum[..., None] + (rgb - lum[..., None]) * k, 0, 1)


def blur(rgb: np.ndarray, radius: float) -> np.ndarray:
    im = Image.fromarray((np.clip(rgb, 0, 1) * 255).astype(np.uint8))
    return np.asarray(im.filter(ImageFilter.GaussianBlur(radius)), dtype=np.float32) / 255


def edge_fade(h: int, w: int, feather: float) -> np.ndarray:
    """四辺へ向かって 0 になるマスク。"""
    y = np.linspace(0, 1, h, dtype=np.float32)[:, None]
    x = np.linspace(0, 1, w, dtype=np.float32)[None, :]
    d = np.minimum(np.minimum(x, 1 - x), np.minimum(y, 1 - y)) / feather
    d = np.clip(d, 0, 1)
    return d * d * (3 - 2 * d)


def prepare(src: Path, spec: dict) -> Image.Image:
    im = Image.open(src).convert("RGBA")
    if "crop" in spec:
        l, t, r, b = spec["crop"]
        im = im.crop((int(l * im.width), int(t * im.height), int(r * im.width), int(b * im.height)))
    arr = np.asarray(im, dtype=np.float32) / 255
    rgb, alpha = arr[..., :3], arr[..., 3]
    h, w = alpha.shape
    extent = None

    if spec["mask"] == "circle":
        yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
        d = np.hypot((xx - w / 2) / w, (yy - h / 2) / h)
        r = spec["radius"]
        alpha = np.clip((r - d) / 0.012, 0, 1)
    elif spec["mask"] == "foliage":
        black = spec.get("black", 0) / 255
        rgb = np.clip((rgb - black) / (1 - black), 0, 1)
        yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
        d = np.hypot((xx / w - 0.5) / 0.5, (yy / h - 0.5) / 0.5)
        # 明るい葉むらは遠くまで残し、暗い隙間は早く消す。輪郭が丸ではなく樹冠の形になる
        lum = rgb @ np.array([0.299, 0.587, 0.114], dtype=np.float32)
        lb = blur(np.repeat(lum[..., None], 3, axis=2), w * 0.035)[..., 0]
        lb = lb / max(float(lb.max()), 1e-6)
        reach = 0.62 + 0.42 * np.clip(lb / 0.45, 0, 1)
        t = np.clip((reach - d) / 0.22, 0, 1)
        alpha = t * t * (3 - 2 * t)
        # 樹冠より下は、幹と根のまわりだけを残す（うしろの光のもやを板に見せない）
        v = np.clip((yy / h - 0.56) / 0.38, 0, 1)
        half = 0.4 - 0.2 * v
        side = np.clip((half - np.abs(xx / w - 0.5)) / 0.17, 0, 1)
        side = side * side * (3 - 2 * side)
        into = np.clip((yy / h - 0.46) / 0.14, 0, 1)
        alpha = alpha * (1 - into * (1 - side))
        # 葉むらとうしろのもやが元の絵の端まで届いていると、端がまっすぐな縁として見える。
        # 四角ではなく丸く、中心から離れるほどなだらかに消す
        # （大きさと位置は変えないよう、切り詰める範囲は消す前の形で決める）
        extent = alpha
        far = np.clip((1.02 - d) / 0.46, 0, 1)
        alpha = alpha * far * far * (3 - 2 * far)
    else:
        # 背景除去の縁に残る白っぽいにじみを落とす
        alpha = np.clip((alpha - 0.25) / 0.6, 0, 1)

    if spec.get("soften"):
        k = spec["soften"]
        rgb = rgb * (1 - k) + blur(rgb, w * 0.012) * k
    rgb = saturate(rgb * spec["gain"], spec["sat"])
    body = np.clip(rgb, 0, 1) * alpha[..., None]

    # 被写体のある範囲に切り詰めてから、正方形のキャンバスの中央に置く
    ys, xs = np.nonzero((alpha if extent is None else extent) > 0.03)
    body = body[ys.min() : ys.max() + 1, xs.min() : xs.max() + 1]
    bh, bw = body.shape[:2]
    k = SIZE * spec["scale"] / max(bh, bw)
    body_im = Image.fromarray((body * 255).astype(np.uint8)).resize(
        (max(1, round(bw * k)), max(1, round(bh * k))), Image.LANCZOS
    )
    canvas = Image.new("RGB", (SIZE, SIZE))
    canvas.paste(body_im, ((SIZE - body_im.width) // 2, (SIZE - body_im.height) // 2))
    out = np.asarray(canvas, dtype=np.float32) / 255

    # 光のにじみ（近いものと遠いもの）をスクリーン合成で足す
    g = spec["glow"]
    for radius, amount in ((SIZE * 0.02, 0.55 * g), (SIZE * 0.07, 0.5 * g)):
        halo = blur(out, radius) * amount
        out = 1 - (1 - out) * (1 - np.clip(halo, 0, 1))
    out *= edge_fade(SIZE, SIZE, 0.08)[..., None]
    result = Image.fromarray((np.clip(out, 0, 1) * 255).astype(np.uint8))
    if "squash" in spec:
        result = result.resize((SIZE, round(SIZE * spec["squash"])), Image.LANCZOS)
    return result


def main(world: str):
    src_dir = ROOT / "assets-src" / "img" / world
    out_dir = ROOT / "public" / "img" / world
    out_dir.mkdir(parents=True, exist_ok=True)
    for name, spec in SPRITES.items():
        src = src_dir / f"{name}.png"
        if not src.exists():
            print(f"skip {name}: {src} がありません")
            continue
        prepare(src, spec).save(out_dir / f"{name}.jpg", quality=88)
        print(f"{name}.jpg")
    bg = src_dir / "bg.png"
    if bg.exists():
        im = Image.open(bg).convert("RGB")
        im = im.resize((1920, round(1920 * im.height / im.width)), Image.LANCZOS)
        im.save(out_dir / "bg.jpg", quality=84)
        print("bg.jpg")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "lunar")
