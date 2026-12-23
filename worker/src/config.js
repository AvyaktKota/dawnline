// Reads config.toml ([you], [wake_call]) and alarm.toml into plain objects.
import { parse } from "smol-toml";
import { zonedTime, MINUTE } from "./time.js";

const ALL_DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const int = (v, fallback) => (Number.isFinite(Number(v)) ? Math.trunc(Number(v)) : fallback);

export function readConfig(text) {
  const raw = text ? parse(text) : {};
  const you = raw.you ?? {};
  const wake = raw.wake_call ?? {};
  const days = Array.isArray(wake.days) ? wake.days.map((d) => String(d).toLowerCase().slice(0, 3)) : ALL_DAYS;
  return {
    timezone: String(you.timezone || "America/Los_Angeles"),
    enabled: wake.calls_enabled !== false,
    daily: {
      enabled: wake.time !== "off" && wake.time !== false,
      time: typeof wake.time === "string" && /^\d{1,2}:\d{2}$/.test(wake.time) ? wake.time : "08:00",
      days: days.filter((d) => ALL_DAYS.includes(d)),
      maxCalls: clamp(int(wake.max_calls_per_day, 3), 1, 6),
      retryMinutes: Math.max(2, int(wake.retry_minutes, 10)),
      callbackMinutes: Math.max(5, int(wake.callback_minutes, 60)),
      // The first call of the day only starts this late after its time (if the dialer was down).
      catchUpMinutes: 120,
    },
    style: wake.style === "normal" ? "normal" : "short",
  };
}

/** Every alarm in alarm.toml: the top-level one and any [[alarm]] entries. */
export function readAlarms(text, tz) {
  if (!text) return [];
  const raw = parse(text);
  const entries = [];
  if (raw.date) entries.push(raw);
  if (Array.isArray(raw.alarm)) entries.push(...raw.alarm);
  const alarms = [];
  for (const a of entries) {
    if (!a.date || !a.time) continue;
    const date = String(a.date);
    const start = zonedTime(date, a.time, tz);
    const until = a.until ? zonedTime(date, a.until, tz) : start + 45 * MINUTE;
    if (until <= start) continue;
    alarms.push({
      key: `${date} ${a.time}-${a.until ?? "+45"}`,
      start,
      until,
      retryMinutes: clamp(int(a.retry_minutes, 1), 1, 30),
      stopOnAnswer: String(a.stop_when ?? "awake").toLowerCase() === "answered",
      style: a.style ? String(a.style) : null,
    });
  }
  return alarms;
}
