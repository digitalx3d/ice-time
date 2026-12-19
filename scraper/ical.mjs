// A small reader for iCalendar (.ics) feeds, enough for the SportsEngine event feeds the Ice Dens
// publish. Handles folded lines, one-off events, DAILY and WEEKLY repeat rules (INTERVAL, UNTIL,
// COUNT, BYDAY), skipped dates (EXDATE) and moved or cancelled single dates (RECURRENCE-ID).
// Times are returned as Arizona local "YYYY-MM-DD" and "HH:MM"; Arizona has no daylight saving,
// so a UTC time is always 7 hours ahead.

const DAY_CODES = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

function unfold(text) {
  return text.replace(/\r\n/g, '\n').replace(/\n[ \t]/g, '').split('\n');
}

function unescapeText(v) {
  return v.replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1');
}

// "20261222T181500" (local) or "20261223T011500Z" (UTC) to { date, time } in Arizona time.
// A bare date "20261222" is an all-day value.
export function icalLocal(value) {
  const m = value.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/);
  if (!m) return null;
  if (!m[4]) return { date: `${m[1]}-${m[2]}-${m[3]}`, time: '' };
  let ms = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
  if (m[7]) ms -= 7 * 3600 * 1000;
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return {
    date: `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`,
    time: `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`,
  };
}

function parseEvents(text) {
  const events = [];
  let cur = null;
  for (const line of unfold(text)) {
    if (line === 'BEGIN:VEVENT') {
      cur = { exdates: [] };
      continue;
    }
    if (line === 'END:VEVENT') {
      if (cur) events.push(cur);
      cur = null;
      continue;
    }
    if (!cur) continue;
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const name = line.slice(0, colon).split(';')[0].toUpperCase();
    const value = line.slice(colon + 1);
    if (name === 'EXDATE') cur.exdates.push(...value.split(','));
    else if (name === 'SUMMARY' || name === 'DESCRIPTION' || name === 'LOCATION') cur[name.toLowerCase()] = unescapeText(value);
    else if (name === 'DTSTART') cur.dtstart = value;
    else if (name === 'DTEND') cur.dtend = value;
    else if (name === 'RRULE') cur.rrule = value;
    else if (name === 'UID') cur.uid = value;
    else if (name === 'RECURRENCE-ID') cur.recurrenceId = value;
    else if (name === 'STATUS') cur.status = value.toUpperCase();
  }
  return events;
}

const toMs = (date, time) => Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10), +(time || '00:00').slice(0, 2), +(time || '00:00').slice(3, 5));
const fromMs = (ms) => new Date(ms).toISOString().slice(0, 10);

// Every start date an event's repeat rule produces, from its first date up to lastDate.
function expandDates(first, rrule, lastDate, untilLocal) {
  const rule = Object.fromEntries(rrule.split(';').map((kv) => kv.split('=')));
  const interval = Math.max(1, Number(rule.INTERVAL || 1));
  const count = rule.COUNT ? Number(rule.COUNT) : Infinity;
  const stop = untilLocal && untilLocal < lastDate ? untilLocal : lastDate;
  const out = [];
  const DAY = 86400000;
  const firstMs = toMs(first);
  if (rule.FREQ === 'DAILY') {
    for (let ms = firstMs; fromMs(ms) <= stop && out.length < count; ms += interval * DAY) out.push(fromMs(ms));
    return out;
  }
  if (rule.FREQ === 'WEEKLY') {
    const firstDow = new Date(firstMs).getUTCDay();
    const days = (rule.BYDAY ? rule.BYDAY.split(',') : [DAY_CODES[firstDow]]).map((c) => DAY_CODES.indexOf(c.slice(-2))).filter((d) => d >= 0).sort();
    const weekStart = firstMs - firstDow * DAY; // Sunday of the first week
    for (let w = 0; out.length < count; w += interval) {
      const base = weekStart + w * 7 * DAY;
      if (fromMs(base) > stop) break;
      for (const d of days) {
        const ms = base + d * DAY;
        if (ms < firstMs) continue;
        const iso = fromMs(ms);
        if (iso > stop || out.length >= count) break;
        out.push(iso);
      }
    }
    return out;
  }
  return null; // a rule this reader does not know
}

// All occurrences between start and end (inclusive dates), each as
// { date, start, end, allDay, summary, description, location, uid }.
// Returns { occurrences, unknownRules } so callers can report events they could not expand.
export function icalOccurrences(text, { start, end }) {
  const events = parseEvents(text);
  const occurrences = new Map(); // key uid|date|startTime, so overrides replace the series date
  const overrides = [];
  let unknownRules = 0;

  for (const ev of events) {
    if (!ev.dtstart) continue;
    if (ev.recurrenceId) {
      overrides.push(ev);
      continue;
    }
    const s = icalLocal(ev.dtstart);
    const e = ev.dtend ? icalLocal(ev.dtend) : null;
    if (!s) continue;
    const durMs = e ? toMs(e.date, e.time) - toMs(s.date, s.time) : 0;
    let dates = [s.date];
    if (ev.rrule) {
      const until = ev.rrule.match(/UNTIL=([0-9TZ]+)/)?.[1];
      const untilLocal = until ? icalLocal(until)?.date : null;
      const expanded = expandDates(s.date, ev.rrule, end, untilLocal);
      if (expanded) dates = expanded;
      else unknownRules++;
    }
    const skipped = new Set(ev.exdates.map((x) => icalLocal(x)).filter(Boolean).map((x) => `${x.date}|${x.time}`));
    for (const date of dates) {
      if (date < start || date > end) continue;
      if (skipped.has(`${date}|${s.time}`) || skipped.has(`${date}|`)) continue;
      if (ev.status === 'CANCELLED') continue;
      const endMs = toMs(date, s.time) + durMs;
      occurrences.set(`${ev.uid}|${date}|${s.time}`, {
        date,
        start: s.time,
        end: s.time ? new Date(endMs).toISOString().slice(11, 16) : '',
        allDay: !s.time,
        summary: ev.summary || '',
        description: ev.description || '',
        location: ev.location || '',
        uid: ev.uid || '',
      });
    }
  }

  // A RECURRENCE-ID event replaces (or cancels) one date of its series.
  for (const ov of overrides) {
    const r = icalLocal(ov.recurrenceId);
    if (r) occurrences.delete(`${ov.uid}|${r.date}|${r.time}`);
    if (ov.status === 'CANCELLED') continue;
    const s = icalLocal(ov.dtstart);
    const e = ov.dtend ? icalLocal(ov.dtend) : null;
    if (!s || s.date < start || s.date > end) continue;
    occurrences.set(`${ov.uid}|${s.date}|${s.time}|override`, {
      date: s.date,
      start: s.time,
      end: e ? e.time : '',
      allDay: !s.time,
      summary: ov.summary || '',
      description: ov.description || '',
      location: ov.location || '',
      uid: ov.uid || '',
    });
  }

  const list = [...occurrences.values()].sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
  return { occurrences: list, unknownRules };
}
