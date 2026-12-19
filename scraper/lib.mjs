// Shared helpers: polite fetching, date math, eligibility, output formatting.

import fs from 'node:fs';

export const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

// Pause between every request so we never hammer a rink's servers.
export const REQUEST_GAP_MS = 1000;

let lastRequestAt = 0;

// DaySmart's JSON:API answers 406 to a bare "application/json", so ask for its media type too.
export async function politeFetch(url, { accept = 'application/vnd.api+json, application/json, */*', retries = 2 } = {}) {
  const wait = lastRequestAt + REQUEST_GAP_MS - Date.now();
  if (wait > 0) await sleep(wait);
  lastRequestAt = Date.now();
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'user-agent': USER_AGENT, accept } });
      if (res.status >= 500 && attempt < retries) {
        lastErr = new Error(`HTTP ${res.status} for ${url}`);
        await sleep(3000);
        continue;
      }
      return res;
    } catch (err) {
      lastErr = err;
      await sleep(3000);
    }
  }
  throw lastErr;
}

export async function fetchJson(url) {
  const res = await politeFetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.json();
}

export async function fetchText(url) {
  const res = await politeFetch(url, { accept: 'text/html' });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.text();
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Arizona does not observe daylight saving time, so local time is always UTC-7.
export function arizonaNow() {
  const d = new Date(Date.now() - 7 * 3600 * 1000);
  return d.toISOString().slice(0, 19); // "YYYY-MM-DDTHH:MM:SS" in Arizona local time
}

export function addDays(isoDate, n) {
  const d = new Date(isoDate + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export function dayName(isoDate) {
  return DAYS[new Date(isoDate + 'T00:00:00Z').getUTCDay()];
}

// "13:45" -> "1:45pm"
export function prettyTime(hhmm) {
  let [h, m] = hhmm.split(':').map(Number);
  const ap = h >= 12 ? 'pm' : 'am';
  h = h % 12 || 12;
  return `${h}:${String(m).padStart(2, '0')}${ap}`;
}

// "3:30 pm" -> "15:30"
export function to24h(text) {
  const m = text.trim().match(/^(\d{1,2}):(\d{2})\s*([ap])m$/i);
  if (!m) return null;
  let h = Number(m[1]) % 12;
  if (m[3].toLowerCase() === 'p') h += 12;
  return `${String(h).padStart(2, '0')}:${m[2]}`;
}

/**
 * Hand-typed time ranges from rink web pages, to 24-hour start and end:
 *   "10:00-12:50pm", "8:30-9:50am", "410-510pm", "5:00 p.m. - 5:45 p.m.", "11:00am - 1:00pm"
 * When only the end says am or pm, the start takes whichever reading keeps the session
 * under five hours and ending after it starts. Returns null if it can't make sense of it.
 */
export function parseLooseRange(text) {
  const t = String(text || '').toLowerCase().replace(/\./g, '').replace(/\s+/g, ' ');
  const m = t.match(/(\d{1,2})(?::?(\d{2}))?\s*(am|pm|a|p)?\s*(?:-|to|until)\s*(\d{1,2})(?::?(\d{2}))?\s*(am|pm|a|p)\b/);
  if (!m) return null;
  const toMin = (h, mm, ap) => (Number(h) % 12) * 60 + Number(mm || 0) + (ap && ap[0] === 'p' ? 720 : 0);
  const end = toMin(m[4], m[5], m[6]);
  let start;
  if (m[3]) start = toMin(m[1], m[2], m[3]);
  else {
    const same = toMin(m[1], m[2], m[6]);
    const other = toMin(m[1], m[2], m[6][0] === 'p' ? 'am' : 'pm');
    start = same < end && end - same <= 300 ? same : other;
  }
  if (!(start < end) || end - start > 600 || Number(m[1]) > 12 || Number(m[4]) > 12) return null;
  const hhmm = (x) => `${String(Math.floor(x / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`;
  return { start: hhmm(start), end: hhmm(end) };
}

const MONTH_NAMES = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
// "December" / "Dec" -> 1-12, or 0 if it isn't a month.
export function monthNumber(word) {
  return MONTH_NAMES.indexOf(String(word || '').slice(0, 3).toLowerCase()) + 1;
}

// A month and day with no year: the year that puts it nearest today (a December page
// that mentions "January 2" means next January).
export function inferDate(month, day, today, year) {
  const mk = (y) => `${y}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  if (year) return mk(String(year).length === 2 ? 2000 + Number(year) : Number(year));
  const y = Number(today.slice(0, 4));
  const cands = [y - 1, y, y + 1].map(mk);
  const dist = (d) => Math.abs(new Date(d + 'T00:00:00Z') - new Date(today + 'T00:00:00Z'));
  return cands.sort((a, b) => dist(a) - dist(b))[0];
}

export function daysBetween(a, b) {
  return Math.round((new Date(b + 'T00:00:00Z') - new Date(a + 'T00:00:00Z')) / 864e5);
}

const MON_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function shortDate(iso) {
  return `${MON_SHORT[Number(iso.slice(5, 7)) - 1]} ${Number(iso.slice(8, 10))}`;
}

/**
 * Camps and clinic packages: one line for the detail popup, e.g.
 * "3 days, Dec 28 to Dec 30. Whole camp: $150".
 */
export function seriesText(dates, total) {
  const ds = [...new Set(dates)].sort();
  if (!ds.length) return '';
  const span = ds.length === 1 ? shortDate(ds[0]) : `${shortDate(ds[0])} to ${shortDate(ds[ds.length - 1])}`;
  const what = `${ds.length} ${ds.length === 1 ? 'day' : 'days'}, ${span}`;
  return total ? `${what}. ${total}` : what;
}

// ---------- school calendar ----------

/** Reads and checks scraper/school-calendar.json. Throws with a plain message if it is malformed. */
export function loadSchoolCalendar(file) {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const bad = (m) => {
    throw new Error(`school-calendar.json: ${m}`);
  };
  const isTime = (t) => typeof t === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(t);
  const isDate = (d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d);
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const n = raw.normalDays || bad('normalDays is missing');
  if (!Array.isArray(n.weekdays) || !n.weekdays.every((d) => days.includes(d))) bad('normalDays.weekdays must list days like "Mon"');
  if (!isTime(n.start) || !isTime(n.end) || n.start >= n.end) bad('normalDays start and end must be "HH:MM", start before end');
  const mins = (v, name) => {
    const x = Number(v);
    if (v === undefined || v === null || v === '' || !Number.isFinite(x) || x < 0 || x > 240) bad(`${name} must be a number of minutes from 0 to 240`);
    return x;
  };
  const tr = raw.travel || bad('travel is missing (gear, shower and drive minutes)');
  const drives = tr.driveMinutes;
  if (!drives || typeof drives !== 'object' || !Object.keys(drives).length) bad('travel.driveMinutes must list at least one rink');
  const travel = {
    gearOnMinutes: mins(tr.gearOnMinutes, 'travel.gearOnMinutes'),
    gearOffMinutes: mins(tr.gearOffMinutes, 'travel.gearOffMinutes'),
    showerMinutes: mins(tr.showerMinutes, 'travel.showerMinutes'),
    homeToSchoolMinutes: mins(tr.homeToSchoolMinutes, 'travel.homeToSchoolMinutes'),
    driveMinutes: Object.fromEntries(Object.entries(drives).map(([rink, v]) => [rink, mins(v, `travel.driveMinutes "${rink}"`)])),
  };
  const noSchool = (raw.noSchool || []).map((x, i) => {
    if (!isDate(x.from) || !isDate(x.to || x.from) || (x.to || x.from) < x.from) bad(`noSchool entry ${i + 1} needs from/to dates`);
    return { from: x.from, to: x.to || x.from, label: String(x.label || 'No school') };
  });
  const shortDays = (raw.shortDays || []).map((x, i) => {
    if (!isDate(x.date) || !isTime(x.start) || !isTime(x.end) || x.start >= x.end) bad(`shortDays entry ${i + 1} needs a date and start/end times`);
    return { date: x.date, start: x.start, end: x.end, label: String(x.label || 'Different hours') };
  });
  return { travel, normalDays: { weekdays: n.weekdays, start: n.start, end: n.end }, noSchool, shortDays };
}

export function stripHtml(s) {
  return (s || '')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&#39;|&rsquo;|&#8217;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Decide whether a skater of `kidAge` can attend, given the session's stated rules.
 * Returns { status: 'open' | 'not-open' | 'unclear', label }.
 *   minAge / maxAge: numbers or null (maxAge 0 or null means no upper limit)
 *   minBirthdate / maxBirthdate: 'YYYY-MM-DD' or null (maxBirthdate = latest birthdate allowed,
 *     i.e. the youngest skater allowed)
 */
export function eligibility({ kidAge, today, minAge, maxAge, minBirthdate, maxBirthdate, label }) {
  const reasons = [];
  let status = 'open';
  if (minAge != null && minAge > kidAge) status = 'not-open';
  if (maxAge && maxAge < kidAge) status = 'not-open';
  if (maxBirthdate) {
    // A kid who is exactly kidAge today was born on or before (today - kidAge years)
    // and after (today - kidAge-1 years). Youngest possible birthdate for this age:
    const youngest = shiftYears(today, -kidAge);
    const oldest = addDays(shiftYears(today, -(kidAge + 1)), 1);
    if (maxBirthdate < oldest) status = 'not-open';
    else if (maxBirthdate < youngest && status === 'open') status = 'unclear';
    reasons.push(`born on or before ${maxBirthdate}`);
  }
  if (minBirthdate && minBirthdate > shiftYears(today, -kidAge)) status = 'not-open';
  return { status, label: [label, ...reasons].filter(Boolean).join('; ') };
}

function shiftYears(isoDate, n) {
  const [y, m, d] = isoDate.split('-').map(Number);
  return `${y + n}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

// ---------- output ----------

export const COLUMNS = [
  ['rink', 'Rink'],
  ['date', 'Date'],
  ['day', 'Day'],
  ['time', 'Start-End'],
  ['kindLabel', 'Kind'],
  ['type', 'Session type'],
  ['ages', 'Ages / eligibility'],
  ['price', 'Price'],
  ['spots', 'Spots left'],
  ['url', 'Booking URL'],
  ['notes', 'Notes'],
  ['series', 'Camp or package'],
];

export function sortSessions(rows) {
  return rows.sort(
    (a, b) => a.date.localeCompare(b.date) || a.start.localeCompare(b.start) || a.rink.localeCompare(b.rink),
  );
}

export function toCsv(rows) {
  const esc = (v) => {
    const s = String(v ?? '');
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  // Program is CSV-only (too wide for the markdown table); calendar.mjs reads it back for titles.
  const header = [...COLUMNS.map(([, h]) => h), 'Eligibility status', 'Program'];
  const lines = [header.map(esc).join(',')];
  for (const r of rows) lines.push([...COLUMNS.map(([k]) => r[k]), r.eligibility, r.programName].map(esc).join(','));
  return lines.join('\r\n') + '\r\n';
}

export function toMarkdownTable(rows, { linkText = 'Book' } = {}) {
  const cell = (s) => String(s ?? '').replace(/\|/g, '/').replace(/\n/g, ' ');
  const out = [];
  out.push('| ' + COLUMNS.map(([, h]) => h).join(' | ') + ' |');
  out.push('|' + COLUMNS.map(() => '---').join('|') + '|');
  for (const r of rows) {
    const vals = COLUMNS.map(([k]) => {
      if (k === 'url') return r.url ? `[${r.urlLabel || linkText}](${r.url})` : '';
      return cell(r[k]);
    });
    out.push('| ' + vals.join(' | ') + ' |');
  }
  return out.join('\n');
}
