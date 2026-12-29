"""ACE-Step 1.5 (turbo) を省メモリ設定で読み込み、テキストから音素材を生成する。

ACE-Step の .venv の python で実行すること:
  $ACESTEP_HOME/.venv/bin/python tools/gen_stems.py generate

設定は Mac (MLX) 向けの省メモリ構成: PyTorch は CPU、MLX へ変換後に PyTorch 側の重みを解放、
DiT は bf16、VAE は半精度・分割デコード、言語モデルなし。常駐およそ 12GB、60 秒の生成が 10 秒前後。
"""
import gc
import os
import shutil
import sys
import tempfile
import time
from pathlib import Path

from config import ACESTEP_HOME


class AceStepRunner:
    def __init__(self):
        if not (ACESTEP_HOME / "acestep").is_dir():
            sys.exit(f"ACE-Step が見つかりません: {ACESTEP_HOME}（環境変数 ACESTEP_HOME で場所を指定）")
        os.environ.setdefault("HF_HUB_DISABLE_XET", "1")
        os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")
        os.environ["ACESTEP_MLX_VAE_FP16"] = "1"
        os.environ["ACESTEP_MLX_VAE_CHUNK"] = "192"
        os.chdir(ACESTEP_HOME)
        sys.path.insert(0, str(ACESTEP_HOME))

        import mlx.core as mx
        import torch
        from mlx.utils import tree_map

        mx.set_cache_limit(int(1e9))

        from acestep.handler import AceStepHandler
        from acestep.inference import GenerationConfig, GenerationParams, generate_music
        from acestep.llm_inference import LLMHandler

        self._GenerationConfig = GenerationConfig
        self._GenerationParams = GenerationParams
        self._generate_music = generate_music

        t0 = time.time()
        dit = AceStepHandler()
        status, ok = dit.initialize_service(
            project_root=str(ACESTEP_HOME), config_path="acestep-v15-turbo", device="cpu"
        )
        if not ok:
            sys.exit(f"ACE-Step の初期化に失敗: {status}")

        mlx_dit = getattr(dit, "use_mlx_dit", False) and getattr(dit, "mlx_decoder", None) is not None
        if mlx_dit:
            # MLX に変換済みなので PyTorch 側の重みは形だけ残して捨てる
            dit.model.decoder.to("meta")
            if getattr(dit, "use_mlx_vae", False) and getattr(dit, "mlx_vae", None) is not None:
                dit.vae.to("meta")
            dit.mlx_decoder.update(
                tree_map(
                    lambda v: v.astype(mx.bfloat16)
                    if isinstance(v, mx.array) and mx.issubdtype(v.dtype, mx.floating)
                    else v,
                    dit.mlx_decoder.parameters(),
                )
            )
            mx.eval(dit.mlx_decoder.parameters())
            gc.collect()
            mx.clear_cache()
            if torch.backends.mps.is_available():
                torch.mps.empty_cache()

        self.dit = dit
        self.llm = LLMHandler()  # 読み込まない（thinking=False で使う）
        self.load_seconds = round(time.time() - t0, 1)
        print(f"[acestep] ready in {self.load_seconds}s (mlx_dit={bool(mlx_dit)})", flush=True)

    def generate(self, *, caption: str, keyscale: str, bpm: int, duration: float, seed: int, out_wav: Path) -> float:
        """1 本生成して out_wav に保存し、かかった秒数を返す。"""
        params = self._GenerationParams(
            caption=caption,
            lyrics="[Instrumental]",
            instrumental=True,
            keyscale=keyscale,
            bpm=bpm,
            timesignature="4",
            duration=duration,
            thinking=False,
            inference_steps=8,
            seed=seed,
        )
        config = self._GenerationConfig(batch_size=1, audio_format="wav", use_random_seed=False, seeds=[seed])
        t = time.time()
        with tempfile.TemporaryDirectory(prefix="eluna-ace-") as tmp:
            res = self._generate_music(self.dit, self.llm, params, config, save_dir=tmp)
            if not res.success or not res.audios:
                raise RuntimeError(f"generation failed: {res.error}")
            out_wav.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(res.audios[0]["path"], out_wav)
        return round(time.time() - t, 1)
