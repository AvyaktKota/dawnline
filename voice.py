"""The call voice: config.toml [voice], read fresh at the start of every call."""

from __future__ import annotations

import logging
import tomllib
from dataclasses import dataclass

log = logging.getLogger("dawnline")

DEFAULT_VOICE_MODEL = "cartesia/sonic-3.6"
DEFAULT_VOICE_ID = "5cad89c9-d88a-4832-89fb-55f2f16d13d3"  # Cartesia "Brandon": confident, clear American male


@dataclass
class Voice:
    model: str = DEFAULT_VOICE_MODEL  # any LiveKit Inference voice model: no extra account
    voice: str = DEFAULT_VOICE_ID
    speed: float = 1.0
    eleven_voice: str = ""  # optional: an ElevenLabs voice ID, tried first (needs ELEVEN_API_KEY)
    eleven_model: str = "eleven_flash_v2_5"

    def label(self) -> str:
        first = f"elevenlabs {self.eleven_model} ({self.eleven_voice}), then " if self.eleven_voice else ""
        return f"{first}{self.model} ({self.voice})"


def read_voice(config_text: str | None) -> Voice:
    """config.toml [voice], with defaults for anything missing or invalid."""
    try:
        raw = tomllib.loads(config_text or "").get("voice", {})
    except tomllib.TOMLDecodeError:
        log.warning("config.toml doesn't parse; using the default voice")
        raw = {}
    v = Voice()
    v.model = str(raw.get("model") or v.model)
    v.voice = str(raw.get("voice") or v.voice)
    try:
        v.speed = min(1.5, max(0.6, float(raw.get("speed", 1.0))))
    except (TypeError, ValueError):
        v.speed = 1.0
    v.eleven_voice = str(raw.get("eleven_voice") or "")
    v.eleven_model = str(raw.get("eleven_model") or v.eleven_model)
    return v


def speed_options(model: str, speed: float) -> dict:
    """Each provider names its speed setting differently."""
    if model.startswith("cartesia"):
        return {"speed": speed} if speed != 1.0 else {}
    if model.startswith("inworld"):
        return {"speaking_rate": speed, "delivery_mode": "STABLE"}  # steady, serious
    return {}
