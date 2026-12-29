"""生成した音素材を「重ねても濁らないか」の観点で測る。

耳の代わりに数値で確かめるための道具:
- chroma  : 12 音それぞれのエネルギー分布（スペクトルのピークから算出）
- tuning  : A=440Hz からのずれ（半音単位）。ずれた素材同士を重ねるとうなりが出る
- fit     : ワールドの音階（白鍵 = C メジャー / A マイナー）に収まっている割合
- root    : 最も強く鳴っている音。ドローンの土台が何の音か
- flux    : 音の立ち上がりの鋭さ。大きいと打楽器的（ビートが混ざっている）
"""
import numpy as np
import soundfile as sf
from scipy import signal

SR = 22050
NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
DIATONIC = [0, 2, 4, 5, 7, 9, 11]
# 土台として心地よい音（A マイナー / C メジャーで安定する音）。F と B が主役だと濁りやすい。
ROOT_PREF = {9: 1.0, 0: 1.0, 4: 0.8, 7: 0.7, 2: 0.6, 5: 0.25, 11: 0.0}


def load_mono(path) -> np.ndarray:
    x, sr = sf.read(str(path), always_2d=True, dtype="float32")
    m = x.mean(axis=1)
    if sr != SR:
        g = int(np.gcd(sr, SR))
        m = signal.resample_poly(m, SR // g, sr // g)
    return m.astype(np.float32)


def chroma_and_tuning(x: np.ndarray):
    n = 8192
    f, _, z = signal.stft(x, fs=SR, nperseg=n, noverlap=n - 2048, window="hann", padded=False, boundary=None)
    s = np.abs(z)
    band = (f >= 60) & (f <= 2200)
    fb, sb = f[band], s[band]
    mid = sb[1:-1]
    frame_max = sb.max(axis=0, keepdims=True) + 1e-12
    peaks = (mid > sb[:-2]) & (mid >= sb[2:]) & (mid > 0.06 * frame_max)
    # 放物線補間でピークの周波数を細かく求める
    a, b, c = np.log(sb[:-2] + 1e-12), np.log(mid + 1e-12), np.log(sb[2:] + 1e-12)
    denom = a - 2 * b + c
    safe = np.where(np.abs(denom) > 1e-9, denom, 1.0)
    delta = np.where(np.abs(denom) > 1e-9, 0.5 * (a - c) / safe, 0.0)
    delta = np.clip(delta, -0.5, 0.5)
    freq = fb[1:-1, None] + delta * (f[1] - f[0])
    w = mid * peaks
    # 静かな区間は数えない
    gate = frame_max[0] > 0.02 * frame_max.max()
    w = w[:, gate]
    freq = freq[:, gate]
    if w.sum() <= 0:
        return np.zeros(12), 0.0, 0.0
    midi = 69 + 12 * np.log2(np.maximum(freq, 1e-6) / 440.0)
    dev = midi - np.round(midi)
    ang = 2 * np.pi * dev
    cs, sn = (w * np.cos(ang)).sum(), (w * np.sin(ang)).sum()
    tuning = float(np.arctan2(sn, cs) / (2 * np.pi))
    strength = float(np.hypot(cs, sn) / w.sum())
    pc = np.round(midi - tuning).astype(int) % 12
    chroma = np.bincount(pc.ravel(), weights=w.ravel(), minlength=12).astype(float)
    chroma /= chroma.sum()
    return chroma, tuning, strength


def scale_fit(chroma: np.ndarray, tonic: int) -> float:
    return float(sum(chroma[(tonic + d) % 12] for d in DIATONIC))


def onset_flux(x: np.ndarray):
    _, _, z = signal.stft(x, fs=SR, nperseg=1024, noverlap=512, window="hann", padded=False, boundary=None)
    s = np.abs(z)
    d = np.maximum(s[:, 1:] - s[:, :-1], 0).sum(axis=0)
    e = s[:, 1:].sum(axis=0) + 1e-9
    loud = e > 0.05 * e.max()
    r = (d / e)[loud]
    if r.size == 0:
        return 0.0, 0.0
    return float(r.mean()), float(np.percentile(r, 97))


def analyze(path, scale_root: int = 0, max_shift: int = 3) -> dict:
    x = load_mono(path)
    chroma, tuning, tuning_strength = chroma_and_tuning(x)
    root = int(np.argmax(chroma))
    flux_mean, flux_p97 = onset_flux(x)

    win = SR
    frames = [x[i : i + win] for i in range(0, len(x) - win + 1, win)]
    rms = np.array([np.sqrt(np.mean(fr**2) + 1e-12) for fr in frames]) if frames else np.array([1e-6])
    rms_db = 20 * np.log10(rms)
    spec = np.abs(np.fft.rfft(x * np.hanning(len(x))))
    freqs = np.fft.rfftfreq(len(x), 1 / SR)
    centroid = float((spec * freqs).sum() / (spec.sum() + 1e-9))

    # 実際に鳴っている区間（頭や尻の無音・フェードを除く）
    half = SR // 2
    hw = np.array([np.sqrt(np.mean(x[i : i + half] ** 2) + 1e-12) for i in range(0, len(x) - half + 1, half)])
    hw_db = 20 * np.log10(hw)
    floor = max(float(np.median(hw_db)) - 28, -56.0)
    loud = np.nonzero(hw_db > floor)[0]
    active_start = float(loud[0] * 0.5) if loud.size else 0.0
    active_end = float((loud[-1] + 1) * 0.5) if loud.size else len(x) / SR
    quiet_ratio = float(np.mean(hw_db[loud[0] : loud[-1] + 1] <= floor)) if loud.size else 1.0

    # どれだけ移調すれば音階に最もよく収まるか（-max_shift..+max_shift 半音）
    best = None
    for shift in sorted(range(-max_shift, max_shift + 1), key=abs):
        fit = scale_fit(chroma, (scale_root - shift) % 12)
        new_root = (root + shift - scale_root) % 12
        score = fit + 0.06 * ROOT_PREF.get(new_root, 0.3) - 0.01 * abs(shift)
        if best is None or score > best["score"] + 1e-9:
            best = dict(shift=shift, fit=round(fit, 3), root=NOTE_NAMES[(root + shift) % 12], score=round(score, 3))

    return dict(
        seconds=round(len(x) / SR, 2),
        chroma=[round(float(v), 3) for v in chroma],
        raw_root=NOTE_NAMES[root],
        raw_fit=round(scale_fit(chroma, scale_root), 3),
        tuning=round(tuning, 3),
        tuning_strength=round(tuning_strength, 3),
        flux_mean=round(flux_mean, 4),
        flux_p97=round(flux_p97, 4),
        rms_db=round(float(20 * np.log10(np.sqrt(np.mean(x**2) + 1e-12))), 1),
        rms_min_db=round(float(rms_db.min()), 1),
        rms_range_db=round(float(np.percentile(rms_db, 95) - np.percentile(rms_db, 5)), 1),
        centroid_hz=round(centroid),
        active_start=round(active_start, 1),
        active_end=round(active_end, 1),
        quiet_ratio=round(quiet_ratio, 3),
        best=best,
    )


if __name__ == "__main__":
    import json
    import sys

    for p in sys.argv[1:]:
        print(p, json.dumps(analyze(p), ensure_ascii=False))
