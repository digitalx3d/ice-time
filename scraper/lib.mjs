// Shared helpers: polite fetching, date math, eligibility, output formatting.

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
  ['type', 'Session type'],
  ['ages', 'Ages / eligibility'],
  ['price', 'Price'],
  ['spots', 'Spots left'],
  ['url', 'Booking URL'],
  ['notes', 'Notes'],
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
  const header = [...COLUMNS.map(([, h]) => h), 'Eligibility status'];
  const lines = [header.map(esc).join(',')];
  for (const r of rows) lines.push([...COLUMNS.map(([k]) => r[k]), r.eligibility].map(esc).join(','));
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
