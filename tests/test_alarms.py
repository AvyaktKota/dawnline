"""Wake-up calls in alarm.toml: what the agent's set_alarm / cancel_alarms tools write."""

from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

import pytest

import alarms

TZ = ZoneInfo("America/Los_Angeles")
NOW = datetime(2026, 12, 17, 23, 40, tzinfo=TZ)


def test_add_round_trips_and_drops_past_alarms():
    old = 'date = "2026-12-15"\ntime = "08:00"\nuntil = "08:05"\n'
    out = alarms.add(alarms.parse(old, TZ), alarms.read_when("2026-12-18 07:00", NOW), NOW)
    text = alarms.render(out)
    back = alarms.parse(text, TZ)
    assert [a.start.strftime("%Y-%m-%d %H:%M") for a in back] == ["2026-12-18 07:00"]
    assert back[0].until - back[0].start == timedelta(minutes=45)
    assert back[0].spoken(NOW) == "tomorrow at 7 AM"


def test_late_alarm_stops_at_midnight():
    out = alarms.add([], alarms.read_when("2026-12-17 23:50", NOW), NOW)
    assert out[0].until.strftime("%H:%M") == "23:59"


def test_same_time_replaces_instead_of_duplicating():
    start = alarms.read_when("2026-12-18 07:00", NOW)
    out = alarms.add(alarms.add([], start, NOW), start, NOW, keep_trying=10)
    assert len(out) == 1 and out[0].until - start == timedelta(minutes=10)


def test_remove_one_or_all():
    a = alarms.read_when("2026-12-18 07:00", NOW)
    b = alarms.read_when("2026-12-18 14:30", NOW)
    both = alarms.add(alarms.add([], a, NOW), b, NOW)
    left, n = alarms.remove(both, NOW, b)
    assert n == 1 and [x.start for x in left] == [a]
    left, n = alarms.remove(both, NOW)
    assert n == 2 and left == []


@pytest.mark.parametrize("bad", ["2026-12-17 23:00", "2027-01-30 07:00", "tomorrow 7"])
def test_rejects_past_far_and_unreadable_times(bad):
    with pytest.raises(ValueError):
        alarms.read_when(bad, NOW)


def test_empty_file_is_just_the_header():
    assert alarms.parse(alarms.render([]), TZ) == []
