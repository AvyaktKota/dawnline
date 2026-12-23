// Time-zone helpers. Workers run in UTC; the schedule is in your time zone.

const partsCache = new Map();

function formatter(tz) {
  if (!partsCache.has(tz)) {
    partsCache.set(
      tz,
      new Intl.DateTimeFormat("en-US", {
        timeZone: tz,
        hourCycle: "h23",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        weekday: "short",
      }),
    );
  }
  return partsCache.get(tz);
}

/** Wall-clock parts of an instant in a time zone. */
export function localParts(ms, tz) {
  const out = {};
  for (const p of formatter(tz).formatToParts(new Date(ms))) out[p.type] = p.value;
  return {
    date: `${out.year}-${out.month}-${out.day}`, // YYYY-MM-DD
    hh: Number(out.hour),
    mm: Number(out.minute),
    ss: Number(out.second),
    weekday: out.weekday.toLowerCase().slice(0, 3), // mon, tue, ...
    compact: `${out.year}${out.month}${out.day}-${out.hour}${out.minute}${out.second}`,
  };
}

/** The instant when the clock in `tz` reads `date` (YYYY-MM-DD) at `hhmm` (HH:MM). */
export function zonedTime(date, hhmm, tz) {
  const [y, m, d] = date.split("-").map(Number);
  const [hh, mm] = String(hhmm).split(":").map(Number);
  if (![y, m, d, hh, mm].every(Number.isFinite)) throw new Error(`bad date/time: ${date} ${hhmm}`);
  const wanted = Date.UTC(y, m - 1, d, hh, mm);
  let guess = wanted;
  for (let i = 0; i < 3; i++) {
    const p = localParts(guess, tz);
    const [py, pm, pd] = p.date.split("-").map(Number);
    const seen = Date.UTC(py, pm - 1, pd, p.hh, p.mm);
    if (seen === wanted) break;
    guess += wanted - seen;
  }
  return guess;
}

export const MINUTE = 60_000;
