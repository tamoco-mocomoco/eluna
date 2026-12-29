"""eluna の音素材ツール共通設定。"""
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

# ACE-Step 1.5 を clone して .venv を作ってある場所。
# 環境変数 ACESTEP_HOME か、tools/local.env（リポジトリには含めない）の ACESTEP_HOME=… で指定する。
def _acestep_home() -> Path:
    value = os.environ.get("ACESTEP_HOME")
    local = Path(__file__).resolve().parent / "local.env"
    if not value and local.exists():
        for line in local.read_text().splitlines():
            key, _, rest = line.partition("=")
            if key.strip() == "ACESTEP_HOME" and rest.strip():
                value = rest.strip()
    return Path(value).expanduser() if value else Path.home() / "ACE-Step-1.5"


ACESTEP_HOME = _acestep_home()

RAW_DIR = ROOT / "assets-src" / "stems"  # 生成したままの wav（リポジトリには含めない）
AUDIO_DIR = ROOT / "public" / "audio"  # アプリが読み込む加工済みの音素材

SAMPLE_RATE = 48000
