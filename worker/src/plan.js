// Decides whether to place a call now. Pure: no I/O, so it's easy to test.
import { localParts, zonedTime, MINUTE } from "./time.js";

// After one of these, the daily call is done for the day.
export const DONE_FOR_DAY = new Set(["awake", "stopped", "declined", "hung_up", "wrong_person", "blocked"]);
// Only these end a one-off alarm early (a yes, "stop calling", or the wrong person).
export const ALARM_DONE = new Set(["awake", "stopped", "wrong_person"]);
// With stop_when = "answered", answering and hanging up ends it too.
export const ALARM_ANSWERED = new Set([...ALARM_DONE, "hung_up"]);
export const ALARM_CALLBACK_CAP = 10; // minutes: "call me back" can't snooze an alarm longer

const endOf = (c) => c.endedAt ?? c.placedAt;

/**
 * @param {object} p
 * @param {number} p.now
 * @param {object} p.cfg      from readConfig
 * @param {object[]} p.alarms from readAlarms
 * @param {object[]} p.calls  finished calls: {kind, alarmKey, placedAt, endedAt, outcome, callbackMinutes}
 * @returns {{call?: object, nextAt: number|null, why: string}}
 */
export function plan({ now, cfg, alarms, calls }) {
  if (!cfg.enabled) return { nextAt: null, why: "calls are switched off (calls_enabled = false)" };
  const tz = cfg.timezone;
  const today = localParts(now, tz).date;
  let nextAt = null;
  const later = (t, why) => {
    if (t > now && (nextAt === null || t < nextAt)) nextAt = t;
    return why;
  };

  // One-off alarms come first; while one is running, the daily call waits.
  let alarmRunning = false;
  for (const a of [...alarms].sort((x, y) => x.start - y.start)) {
    if (now >= a.until) continue;
    if (now < a.start) {
      later(a.start, "alarm later");
      continue;
    }
    const mine = calls.filter((c) => c.alarmKey === a.key);
    const done = a.stopOnAnswer ? ALARM_ANSWERED : ALARM_DONE;
    if (mine.some((c) => done.has(c.outcome))) continue;
    alarmRunning = true;
    const last = mine.at(-1);
    const gap = last?.outcome === "callback"
      ? Math.min(last.callbackMinutes || ALARM_CALLBACK_CAP, ALARM_CALLBACK_CAP)
      : a.retryMinutes;
    const due = last ? endOf(last) + gap * MINUTE : a.start;
    if (due >= a.until) continue;
    if (now >= due) {
      return {
        call: {
          kind: "alarm",
          alarmKey: a.key,
          attempt: mine.length + 1,
          maxCalls: 99,
          retryMinutes: a.retryMinutes,
          callbackCap: ALARM_CALLBACK_CAP,
          style: a.style || cfg.style,
        },
        nextAt: null,
        why: `alarm call ${mine.length + 1}`,
      };
    }
    later(due, "next alarm call");
  }
  if (alarmRunning) return { nextAt, why: "alarm running" };

  // The daily wake call.
  const d = cfg.daily;
  if (!d.enabled) return { nextAt, why: "no daily call" };
  const todayCalls = calls.filter((c) => localParts(c.placedAt, tz).date === today);
  const start = zonedTime(today, d.time, tz);
  const weekday = localParts(now, tz).weekday;
  if (!d.days.includes(weekday)) return { nextAt, why: "no daily call today" };
  if (todayCalls.some((c) => c.outcome === "awake" || c.outcome === "stopped")) {
    return { nextAt, why: "already up (or told to stop) today" };
  }
  const daily = todayCalls.filter((c) => c.kind === "daily");
  if (daily.length === 0) {
    if (now < start) {
      later(start, "");
      return { nextAt, why: "daily call later" };
    }
    if (now >= start + d.catchUpMinutes * MINUTE) return { nextAt, why: "missed today's start window" };
    return { call: dailyCall(1, cfg), nextAt: null, why: "daily call 1" };
  }
  const last = daily.at(-1);
  if (DONE_FOR_DAY.has(last.outcome)) return { nextAt, why: `done for today (${last.outcome})` };
  if (daily.length >= d.maxCalls) return { nextAt, why: "used today's calls" };
  const gap = last.outcome === "callback" ? Math.max(5, last.callbackMinutes || d.callbackMinutes) : d.retryMinutes;
  const due = endOf(last) + gap * MINUTE;
  if (now >= due) return { call: dailyCall(daily.length + 1, cfg), nextAt: null, why: `daily call ${daily.length + 1}` };
  later(due, "");
  return { nextAt, why: "next daily call" };
}

function dailyCall(attempt, cfg) {
  return {
    kind: "daily",
    alarmKey: null,
    attempt,
    maxCalls: cfg.daily.maxCalls,
    retryMinutes: cfg.daily.retryMinutes,
    callbackCap: 180,
    style: cfg.style,
  };
}
