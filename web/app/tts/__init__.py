from app import config
from app.tts.base import TTSProvider
from app.tts.edge import EdgeTTSProvider


def get_tts_provider() -> TTSProvider:
    if config.TTS_PROVIDER == "edge":
        return EdgeTTSProvider(voice=config.TTS_VOICE, rate=config.TTS_RATE)
    # 将来在这里接入音色克隆 provider（GPT-SoVITS / CosyVoice / MiniMax voice_id 等）
    raise ValueError(f"未知的 TTS_PROVIDER: {config.TTS_PROVIDER}")
