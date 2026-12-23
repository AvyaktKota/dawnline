"""Wake-up calls in alarm.toml, which the dialer (worker/) reads every minute.

Used by the agent's set_alarm / cancel_alarms tools, so "wake me up at 7" on a
call takes effect right away. Each alarm calls every retry_minutes from its time
until you say yes (or "stop calling"), or until its end time.
"""
from __future__ import annotations

import tomllib
from dataclasses import dataclass
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

HEADER = """\
# Wake-up calls, on top of the daily call (config.toml [wake_call] time).
# The dialer (worker/) reads this file every minute: each alarm calls you every
# retry_minutes from `time` until you say yes (or "stop calling"), or until `until`.
# Claude adds alarms here when you ask on a call. Edit or delete them freely.
"""
KEEP_TRYING_MINUTES = 45
MAX_DAYS_AHEAD = 8


@dataclass
class Alarm:
    start: datetime
    until: datetime
    retry_minutes: int = 1
    stop_when: str = "awake"

    def toml(self) -> str:
        lines = [
            "[[alarm]]",
            f'date = "{self.start:%Y-%m-%d}"',
            f'time = "{self.start:%H:%M}"',
            f'until = "{self.until:%H:%M}"',
            f"retry_minutes = {self.retry_minutes}",
        ]
        if self.stop_when != "awake":
            lines.append(f'stop_when = "{self.stop_when}"')
        return "\n".join(lines)

    def spoken(self, now: datetime) -> str:
        day = "today" if self.start.date() == now.date() else (
            "tomorrow" if self.start.date() == (now + timedelta(days=1)).date() else f"{self.start:%A %B %-d}"
        )
        return f"{day} at {self.start:%-I:%M %p}".replace(":00 ", " ")


def parse(text: str | None, tz: ZoneInfo) -> list[Alarm]:
    """Every alarm in the file (the top-level one and any [[alarm]] entries)."""
    if not text:
        return []
    raw = tomllib.loads(text)
    entries = ([raw] if raw.get("date") else []) + list(raw.get("alarm", []))
    out = []
    for a in entries:
        try:
            day = datetime.strptime(str(a["date"]), "%Y-%m-%d").date()
            start = datetime.combine(day, datetime.strptime(str(a["time"]), "%H:%M").time(), tz)
            until = (
                datetime.combine(day, datetime.strptime(str(a["until"]), "%H:%M").time(), tz)
                if a.get("until")
                else start + timedelta(minutes=KEEP_TRYING_MINUTES)
            )
        except (KeyError, ValueError):
            continue
        out.append(Alarm(start, until, int(a.get("retry_minutes", 1)), str(a.get("stop_when", "awake"))))
    return sorted(out, key=lambda x: x.start)


def render(alarms: list[Alarm]) -> str:
    body = "\n\n".join(a.toml() for a in sorted(alarms, key=lambda x: x.start))
    return HEADER + ("\n" + body + "\n" if body else "")


def upcoming(alarms: list[Alarm], now: datetime) -> list[Alarm]:
    return [a for a in alarms if a.until > now]


def read_when(when: str, now: datetime) -> datetime:
    """'2026-12-18 07:30' (or with a T) in your time zone. Raises ValueError with a speakable reason."""
    text = when.strip().replace("T", " ")
    for fmt in ("%Y-%m-%d %H:%M", "%Y-%m-%d %H:%M:%S"):
        try:
            start = datetime.strptime(text, fmt).replace(tzinfo=now.tzinfo)
            break
        except ValueError:
            continue
    else:
        raise ValueError(f"couldn't read the time {when!r}; use YYYY-MM-DD HH:MM")
    if start < now - timedelta(minutes=1):
        raise ValueError("that time has already passed")
    if start > now + timedelta(days=MAX_DAYS_AHEAD):
        raise ValueError(f"that's more than {MAX_DAYS_AHEAD} days away")
    return start


def add(alarms: list[Alarm], start: datetime, now: datetime, keep_trying: int = KEEP_TRYING_MINUTES) -> list[Alarm]:
    """Upcoming alarms plus a new one at `start` (replacing one at the same time)."""
    keep_trying = max(5, min(int(keep_trying or KEEP_TRYING_MINUTES), 180))
    end_of_day = start.replace(hour=23, minute=59, second=0, microsecond=0)
    new = Alarm(start, min(start + timedelta(minutes=keep_trying), end_of_day))
    kept = [a for a in upcoming(alarms, now) if a.start != start]
    return sorted([*kept, new], key=lambda x: x.start)


def remove(alarms: list[Alarm], now: datetime, start: datetime | None = None) -> tuple[list[Alarm], int]:
    """Drop the alarm at `start`, or every upcoming one. Returns (left, how many removed)."""
    live = upcoming(alarms, now)
    left = [a for a in live if start is not None and a.start != start]
    return left, len(live) - len(left)
