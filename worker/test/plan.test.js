import { test } from "node:test";
import assert from "node:assert/strict";
import { readConfig, readAlarms } from "../src/config.js";
import { plan } from "../src/plan.js";
import { zonedTime, localParts, MINUTE } from "../src/time.js";

const TZ = "America/Los_Angeles";
const at = (date, hhmm) => zonedTime(date, hhmm, TZ);
const CONFIG = `
[you]
timezone = "America/Los_Angeles"
[wake_call]
time = "08:00"
max_calls_per_day = 3
retry_minutes = 10
callback_minutes = 60
style = "short"
`;
const cfg = readConfig(CONFIG);
const call = (kind, date, hhmm, outcome, extra = {}) => ({
  kind,
  alarmKey: null,
  placedAt: at(date, hhmm),
  endedAt: at(date, hhmm) + MINUTE,
  outcome,
  ...extra,
});

test("time zones: 8 AM Pacific, winter and summer", () => {
  assert.equal(new Date(at("2026-12-17", "08:00")).toISOString(), "2026-12-17T16:00:00.000Z");
  assert.equal(new Date(at("2026-07-01", "08:00")).toISOString(), "2026-07-01T15:00:00.000Z");
  assert.equal(new Date(at("2027-03-14", "08:00")).toISOString(), "2027-03-14T15:00:00.000Z"); // DST starts that night
  assert.equal(localParts(at("2026-12-17", "06:05"), TZ).compact, "20261217-060500");
});

test("daily: waits until 8, then calls", () => {
  const before = plan({ now: at("2026-12-18", "07:59"), cfg, alarms: [], calls: [] });
  assert.equal(before.call, undefined);
  assert.equal(before.nextAt, at("2026-12-18", "08:00"));
  const r = plan({ now: at("2026-12-18", "08:00"), cfg, alarms: [], calls: [] });
  assert.equal(r.call.kind, "daily");
  assert.equal(r.call.attempt, 1);
  assert.equal(r.call.style, "short");
});

test("daily: missed call retries after 10 minutes, at most 3 calls", () => {
  const one = [call("daily", "2026-12-18", "08:00", "no_answer")];
  assert.equal(plan({ now: at("2026-12-18", "08:10"), cfg, alarms: [], calls: one }).call, undefined);
  assert.equal(plan({ now: at("2026-12-18", "08:11"), cfg, alarms: [], calls: one }).call.attempt, 2);
  const three = [
    call("daily", "2026-12-18", "08:00", "no_answer"),
    call("daily", "2026-12-18", "08:11", "voicemail"),
    call("daily", "2026-12-18", "08:22", "failed"),
  ];
  assert.equal(plan({ now: at("2026-12-18", "09:00"), cfg, alarms: [], calls: three }).call, undefined);
});

test("daily: awake, stop, decline end the day; callback waits", () => {
  for (const outcome of ["awake", "stopped", "declined", "hung_up"]) {
    const r = plan({ now: at("2026-12-18", "09:00"), cfg, alarms: [], calls: [call("daily", "2026-12-18", "08:00", outcome)] });
    assert.equal(r.call, undefined, outcome);
  }
  const cb = [call("daily", "2026-12-18", "08:00", "callback", { callbackMinutes: 30 })];
  assert.equal(plan({ now: at("2026-12-18", "08:30"), cfg, alarms: [], calls: cb }).call, undefined);
  assert.equal(plan({ now: at("2026-12-18", "08:31"), cfg, alarms: [], calls: cb }).call.attempt, 2);
});

test("daily: no late first call after a long outage, no call on other days", () => {
  assert.equal(plan({ now: at("2026-12-18", "10:01"), cfg, alarms: [], calls: [] }).call, undefined);
  const weekdays = readConfig(CONFIG.replace('time = "08:00"', 'time = "08:00"\ndays = ["mon","tue","wed","thu","fri"]'));
  assert.equal(plan({ now: at("2026-12-19", "08:00"), cfg: weekdays, alarms: [], calls: [] }).call, undefined); // Saturday
  assert.equal(plan({ now: at("2026-12-18", "08:00"), cfg: weekdays, alarms: [], calls: [] }).call.kind, "daily"); // Friday
});

test("alarm: calls every minute from its time until a yes", () => {
  const alarms = readAlarms('date = "2026-12-18"\ntime = "06:00"\nuntil = "06:45"\nretry_minutes = 1', TZ);
  const key = alarms[0].key;
  assert.equal(plan({ now: at("2026-12-18", "05:59"), cfg, alarms, calls: [] }).nextAt, at("2026-12-18", "06:00"));
  const r = plan({ now: at("2026-12-18", "06:00"), cfg, alarms, calls: [] });
  assert.equal(r.call.kind, "alarm");
  assert.equal(r.call.retryMinutes, 1);
  const missed = [{ ...call("alarm", "2026-12-18", "06:00", "no_answer"), alarmKey: key }];
  assert.equal(plan({ now: at("2026-12-18", "06:01"), cfg, alarms, calls: missed }).call, undefined); // ended 6:01, +1 min
  assert.equal(plan({ now: at("2026-12-18", "06:02"), cfg, alarms, calls: missed }).call.attempt, 2);
  const yes = [...missed, { ...call("alarm", "2026-12-18", "06:02", "awake"), alarmKey: key }];
  assert.equal(plan({ now: at("2026-12-18", "06:10"), cfg, alarms, calls: yes }).call, undefined);
  assert.equal(plan({ now: at("2026-12-18", "06:50"), cfg, alarms, calls: [] }).call, undefined); // over
});

test("alarm: declines and hang-ups don't end it, unless stop_when = answered", () => {
  const alarms = readAlarms('date = "2026-12-18"\ntime = "06:00"\nuntil = "06:45"', TZ);
  const key = alarms[0].key;
  const hung = [{ ...call("alarm", "2026-12-18", "06:00", "hung_up"), alarmKey: key }];
  assert.equal(plan({ now: at("2026-12-18", "06:05"), cfg, alarms, calls: hung }).call.attempt, 2);
  const answered = readAlarms('date = "2026-12-18"\ntime = "06:00"\nuntil = "06:45"\nstop_when = "answered"', TZ);
  const hung2 = [{ ...hung[0], alarmKey: answered[0].key }];
  assert.equal(plan({ now: at("2026-12-18", "06:05"), cfg, alarms: answered, calls: hung2 }).call, undefined);
});

test("alarm: snooze is capped at 10 minutes", () => {
  const alarms = readAlarms('date = "2026-12-18"\ntime = "06:00"\nuntil = "07:00"', TZ);
  const cb = [{ ...call("alarm", "2026-12-18", "06:00", "callback", { callbackMinutes: 45 }), alarmKey: alarms[0].key }];
  assert.equal(plan({ now: at("2026-12-18", "06:10"), cfg, alarms, calls: cb }).call, undefined);
  assert.equal(plan({ now: at("2026-12-18", "06:11"), cfg, alarms, calls: cb }).call.attempt, 2);
});

test("an alarm holds the daily call, and a yes to the alarm skips it", () => {
  const alarms = readAlarms('date = "2026-12-18"\ntime = "07:50"\nuntil = "08:30"', TZ);
  const key = alarms[0].key;
  const missed = [{ ...call("alarm", "2026-12-18", "07:58", "no_answer"), alarmKey: key }];
  const r = plan({ now: at("2026-12-18", "08:00"), cfg, alarms, calls: missed });
  assert.equal(r.call?.kind, "alarm");
  const yes = [{ ...call("alarm", "2026-12-18", "07:50", "awake"), alarmKey: key }];
  assert.equal(plan({ now: at("2026-12-18", "08:00"), cfg, alarms, calls: yes }).call, undefined);
});

test("off switch and [[alarm]] lists", () => {
  const off = readConfig(CONFIG.replace("[wake_call]", "[wake_call]\ncalls_enabled = false"));
  assert.equal(plan({ now: at("2026-12-18", "08:00"), cfg: off, alarms: [], calls: [] }).call, undefined);
  const two = readAlarms('[[alarm]]\ndate = "2026-12-18"\ntime = "06:00"\n\n[[alarm]]\ndate = "2026-12-18"\ntime = "14:00"\nuntil = "14:30"', TZ);
  assert.equal(two.length, 2);
  assert.equal(plan({ now: at("2026-12-18", "14:00"), cfg, alarms: two, calls: [] }).call.alarmKey, two[1].key);
});
