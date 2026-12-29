"""ワールドごとの音素材の定義。

各ワールドは 1 つの調（スケール）に統一する。どの素材をどの順で重ねても濁らないことが最優先なので、
- ドラムや強いビートは入れない（テンポの同期が不要になる）
- コード進行の少ない、持続音中心の素材にする
- 生成後に analyze.py で調と音律を測り、外れたものは移調するか捨てる
"""

COMMON = (
    "instrumental, no drums, no percussion, no beat, ambient, healing, meditative, "
    "very slow, sparse, spacious reverb, calm, peaceful"
)

WORLDS = {
    "lunar": dict(
        title="月の森",
        keyscale="A minor",
        scale_root=0,  # 解析時の基準: C メジャー / A マイナー（白鍵）
        bpm=60,
        duration=60.0,
        roles={
            "moon": dict(
                label="月",
                caption="deep warm ambient drone pad, slowly evolving soft analog synth pad, "
                "one sustained chord, no melody, gentle swells, night sky atmosphere, " + COMMON,
            ),
            "tree": dict(
                label="大樹",
                caption="slow legato solo cello with soft low strings, long sustained warm notes, "
                "tender, neoclassical ambient, deep and gentle, " + COMMON,
            ),
            "pond": dict(
                label="泉",
                caption="gentle water stream and soft water drops, underwater hydrophone ambience "
                "with faint glassy harmonic tones, nature soundscape, soothing, " + COMMON,
            ),
            "crystal": dict(
                label="クリスタル",
                caption="crystal singing bowls and soft glass bells, sparse resonant tones with long decay, "
                "shimmering, pure, sound bath, " + COMMON,
            ),
            "flower": dict(
                label="光る花",
                caption="sparse soft felt piano, a few gentle slow notes with long reverb tails, "
                "intimate, tender, neoclassical ambient, " + COMMON,
            ),
            "firefly": dict(
                label="蛍",
                caption="ethereal high shimmering synth pad with glassy airy harmonics, soft distant celesta notes "
                "twinkling slowly, dreamy, weightless, delicate, " + COMMON,
            ),
            "spirit": dict(
                label="精霊",
                caption="ethereal wordless female choir pad, soft angelic voices singing aah, distant, "
                "heavenly, slow sustained harmonies, " + COMMON,
            ),
            "wind": dict(
                label="風",
                caption="solo bamboo flute with long breathy notes, slow and meditative, "
                "soft night wind in the background, zen, " + COMMON,
            ),
        },
    ),
}

# 役割ごとに試す seed。build で良いものから上位を採用する。
SEEDS = [11, 23, 37, 51, 64]
KEEP = 4
