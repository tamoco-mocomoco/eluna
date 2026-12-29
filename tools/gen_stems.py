"""eluna の音素材を ACE-Step で生成し、解析して選別・加工する。

  # 1) 候補を生成（重い。ACE-Step の venv の python で実行）
  $ACESTEP_HOME/.venv/bin/python tools/gen_stems.py generate [--world lunar] [--role moon ...]

  # 2) 解析して上位を採用し、移調・音量調整してアプリ用に書き出す（軽い。何度でもやり直せる）
  $ACESTEP_HOME/.venv/bin/python tools/gen_stems.py build [--world lunar]
"""
import argparse
import json
import subprocess
import sys
from fractions import Fraction
from pathlib import Path

import numpy as np
import soundfile as sf
from scipy import signal

sys.path.insert(0, str(Path(__file__).resolve().parent))
from analyze import analyze  # noqa: E402
from config import AUDIO_DIR, RAW_DIR, SAMPLE_RATE  # noqa: E402
from stem_specs import KEEP, SEEDS, WORLDS  # noqa: E402

HEAD_TRIM = 1.5  # 生成物の頭と尻は立ち上がり・フェードが入りやすいので落とす
TAIL_TRIM = 3.0
TARGET_RMS_DB = -24.0
PEAK_LIMIT_DB = -1.5
MIN_FIT = 0.86


def cmd_generate(args):
    from acestep_runner import AceStepRunner

    runner = None
    for world_id in args.world:
        world = WORLDS[world_id]
        for role, spec in world["roles"].items():
            if args.role and role not in args.role:
                continue
            for seed in args.seeds or SEEDS:
                out = RAW_DIR / world_id / role / f"{seed}.wav"
                if out.exists() and not args.force:
                    continue
                if runner is None:
                    runner = AceStepRunner()
                secs = runner.generate(
                    caption=spec["caption"],
                    keyscale=world["keyscale"],
                    bpm=world["bpm"],
                    duration=world["duration"],
                    seed=seed,
                    out_wav=out,
                )
                print(f"[gen] {world_id}/{role}/{seed} {secs}s", flush=True)
    print("[gen] done", flush=True)


def candidate_score(a: dict) -> float:
    """高いほど「重ねやすい」。音階への収まり・ビートの少なさ・音量の安定で決める。"""
    score = a["best"]["score"]
    score -= max(0.0, a["flux_p97"] - 0.35) * 0.6  # 打楽器的な立ち上がり
    active = a["active_end"] - a["active_start"]
    score -= max(0.0, 45 - active) * 0.01  # 鳴っている時間が短い
    score -= a["quiet_ratio"] * 0.4  # 途中に無音が多い
    return round(score, 3)


def render(src: Path, dst: Path, shift: int, tuning: float, start: float, end: float) -> dict:
    """鳴っている区間を切り出し、移調と音律補正（再サンプリング）、音量調整をして m4a に書き出す。"""
    x, sr = sf.read(str(src), always_2d=True, dtype="float32")
    a = int(max(start, HEAD_TRIM) * sr)
    b = int(min(end, len(x) / sr - TAIL_TRIM) * sr)
    x = x[a:b]
    # 再サンプリングで音程を変える（速さも同じ比率で変わるが、ビートのない素材なので問題にならない）
    factor = 2 ** ((shift - tuning) / 12)
    if abs(factor - 1) > 1e-4:
        fr = Fraction(1 / factor).limit_denominator(2000)
        x = signal.resample_poly(x, fr.numerator, fr.denominator, axis=0).astype(np.float32)
    if sr != SAMPLE_RATE:
        x = signal.resample_poly(x, SAMPLE_RATE, sr, axis=0).astype(np.float32)
    # 低域のごろつきを落とす
    sos = signal.butter(2, 28, "highpass", fs=SAMPLE_RATE, output="sos")
    x = signal.sosfilt(sos, x, axis=0).astype(np.float32)
    rms = float(np.sqrt(np.mean(x**2) + 1e-12))
    gain = 10 ** (TARGET_RMS_DB / 20) / rms
    peak = float(np.abs(x).max()) * gain
    limit = 10 ** (PEAK_LIMIT_DB / 20)
    if peak > limit:
        gain *= limit / peak
    x *= gain
    # 端のクリックを防ぐ短いフェード（ループのつなぎはアプリ側でクロスフェードする）
    n = int(0.05 * SAMPLE_RATE)
    ramp = np.linspace(0, 1, n, dtype=np.float32)[:, None]
    x[:n] *= ramp
    x[-n:] *= ramp[::-1]
    dst.parent.mkdir(parents=True, exist_ok=True)
    tmp = dst.with_suffix(".tmp.wav")
    sf.write(str(tmp), x, SAMPLE_RATE, subtype="PCM_24")
    subprocess.run(
        ["ffmpeg", "-y", "-loglevel", "error", "-i", str(tmp), "-c:a", "aac_at", "-b:a", "160k",
         "-ar", "44100", "-movflags", "+faststart", str(dst)],
        check=True,
    )
    tmp.unlink()
    return dict(seconds=round(len(x) / SAMPLE_RATE, 2), gain_db=round(20 * np.log10(gain), 1))


def cmd_build(args):
    for world_id in args.world:
        world = WORLDS[world_id]
        out_dir = AUDIO_DIR / world_id
        manifest = dict(world=world_id, title=world["title"], keyscale=world["keyscale"], bpm=world["bpm"], roles={})
        report = []
        for role, spec in world["roles"].items():
            cands = []
            # 古い書き出しを消してから作り直す
            for old in out_dir.glob(f"{role}-*.m4a"):
                old.unlink()
            for wav in sorted((RAW_DIR / world_id / role).glob("*.wav")):
                a = analyze(wav, scale_root=world["scale_root"])
                a["seed"] = int(wav.stem)
                a["score"] = candidate_score(a)
                a["ok"] = a["best"]["fit"] >= MIN_FIT
                cands.append(a)
                report.append(dict(role=role, **{k: a[k] for k in (
                    "seed", "score", "ok", "raw_root", "raw_fit", "tuning", "best", "flux_p97", "rms_range_db",
                    "active_start", "active_end", "quiet_ratio", "centroid_hz")}))
            cands.sort(key=lambda a: -a["score"])
            picked = [a for a in cands if a["ok"]][: args.keep]
            if not picked:
                print(f"[build] !! {world_id}/{role}: 採用できる候補がありません（{len(cands)} 本中）")
            takes = []
            for i, a in enumerate(picked):
                name = f"{role}-{i + 1}.m4a"
                info = render(RAW_DIR / world_id / role / f"{a['seed']}.wav", out_dir / name,
                              a["best"]["shift"], a["tuning"], a["active_start"], a["active_end"])
                takes.append(dict(file=name, seed=a["seed"], seconds=info["seconds"], root=a["best"]["root"],
                                  fit=a["best"]["fit"], shift=a["best"]["shift"], score=a["score"]))
                print(f"[build] {world_id}/{name} seed={a['seed']} fit={a['best']['fit']} "
                      f"shift={a['best']['shift']:+d} tune={a['tuning']:+.2f} root={a['best']['root']} "
                      f"flux={a['flux_p97']} score={a['score']}")
            manifest["roles"][role] = dict(label=spec["label"], takes=takes)
        (out_dir).mkdir(parents=True, exist_ok=True)
        (out_dir / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2))
        (RAW_DIR / world_id / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=1))
        print(f"[build] wrote {out_dir / 'manifest.json'}")


def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    g = sub.add_parser("generate")
    g.add_argument("--world", nargs="*", default=list(WORLDS))
    g.add_argument("--role", nargs="*")
    g.add_argument("--seeds", nargs="*", type=int)
    g.add_argument("--force", action="store_true")
    g.set_defaults(fn=cmd_generate)
    b = sub.add_parser("build")
    b.add_argument("--world", nargs="*", default=list(WORLDS))
    b.add_argument("--keep", type=int, default=KEEP)
    b.set_defaults(fn=cmd_build)
    args = ap.parse_args()
    args.fn(args)


if __name__ == "__main__":
    main()
