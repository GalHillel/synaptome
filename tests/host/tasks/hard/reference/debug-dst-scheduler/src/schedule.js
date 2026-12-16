// Computes upcoming run times for daily jobs.
//
// spec: { time: 'HH:MM', timeZone: IANA zone name, weekdays?: number[] (ISO, 1 = Monday ... 7 = Sunday) }
// from: Date or ISO string
// count: how many runs to return
// returns: ISO strings (UTC, Date#toISOString()) of the next `count` runs strictly after `from`

const DAY_MS = 24 * 60 * 60 * 1000;
const formatters = new Map();

function formatter(timeZone) {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    formatters.set(timeZone, f);
  }
  return f;
}

// Wall-clock fields of instant `ms` in `timeZone`.
function wallClock(ms, timeZone) {
  const out = {};
  for (const p of formatter(timeZone).formatToParts(new Date(ms))) {
    if (p.type !== 'literal') out[p.type] = Number(p.value);
  }
  return { y: out.year, m: out.month, d: out.day, h: out.hour, mi: out.minute, s: out.second };
}

// Offset (minutes) of `timeZone` from UTC at instant `ms`.
function offsetAt(ms, timeZone) {
  const w = wallClock(ms, timeZone);
  const asUtc = Date.UTC(w.y, w.m - 1, w.d, w.h, w.mi, w.s);
  return Math.round((asUtc - Math.floor(ms / 1000) * 1000) / 60000);
}

// Instant for wall time y-m-d hh:mm in `timeZone`: earlier occurrence when ambiguous,
// shifted forward by the gap when the wall time does not exist.
function wallToInstant(y, m, d, hh, mm, timeZone) {
  const naive = Date.UTC(y, m - 1, d, hh, mm);
  const before = offsetAt(naive - DAY_MS, timeZone);
  const after = offsetAt(naive + DAY_MS, timeZone);
  const candidates = [...new Set([before, after])]
    .map((off) => naive - off * 60000)
    .filter((t) => {
      const w = wallClock(t, timeZone);
      return w.y === y && w.m === m && w.d === d && w.h === hh && w.mi === mm;
    })
    .sort((a, b) => a - b);
  if (candidates.length > 0) return candidates[0];
  // Gap: interpret with the offset in force before the transition.
  return naive - before * 60000;
}

export function nextRuns(spec, from, count) {
  const match = /^(\d{2}):(\d{2})$/.exec(String(spec?.time));
  if (!match) throw new RangeError(`invalid time: ${spec?.time}`);
  const hh = Number(match[1]);
  const mm = Number(match[2]);
  if (hh > 23 || mm > 59) throw new RangeError(`invalid time: ${spec.time}`);
  const timeZone = spec.timeZone;
  formatter(timeZone); // throws RangeError for an unknown zone

  const startMs = new Date(from).getTime();
  if (Number.isNaN(startMs)) throw new RangeError('invalid from');
  const runs = [];
  if (count <= 0) return runs;

  const today = wallClock(startMs, timeZone);
  for (let k = 0; runs.length < count; k++) {
    if (k > 366 * 20) throw new RangeError('no matching days');
    const day = new Date(Date.UTC(today.y, today.m - 1, today.d + k));
    const y = day.getUTCFullYear();
    const m = day.getUTCMonth() + 1;
    const d = day.getUTCDate();
    const isoWeekday = day.getUTCDay() === 0 ? 7 : day.getUTCDay();
    if (spec.weekdays && !spec.weekdays.includes(isoWeekday)) continue;
    const t = wallToInstant(y, m, d, hh, mm, timeZone);
    if (t > startMs) runs.push(new Date(t).toISOString());
  }
  return runs;
}
