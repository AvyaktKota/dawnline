"""config.toml [voice]: read at the start of every call, with safe defaults."""

from pathlib import Path

from voice import DEFAULT_VOICE_ID, DEFAULT_VOICE_MODEL, read_voice, speed_options


def test_defaults_when_missing_or_broken():
    for text in (None, "", "[voice\nbroken"):
        v = read_voice(text)
        assert (v.model, v.voice, v.speed, v.eleven_voice) == (DEFAULT_VOICE_MODEL, DEFAULT_VOICE_ID, 1.0, "")


def test_reads_and_clamps():
    v = read_voice('[voice]\nmodel = "rime/mistv3"\nvoice = "astra"\nspeed = 9\neleven_voice = "abc"\n')
    assert (v.model, v.voice, v.speed, v.eleven_voice) == ("rime/mistv3", "astra", 1.5, "abc")
    assert v.label().startswith("elevenlabs")


def test_speed_options_per_provider():
    assert speed_options("cartesia/sonic-3.6", 1.0) == {}
    assert speed_options("cartesia/sonic-3.6", 0.9) == {"speed": 0.9}
    assert speed_options("inworld/inworld-tts-2", 1.1)["speaking_rate"] == 1.1
    assert speed_options("rime/mistv3", 1.2) == {}


def test_example_config_has_a_voice():
    v = read_voice((Path(__file__).resolve().parent.parent / "config.toml").read_text())
    assert v.model.startswith("cartesia/") and v.voice
