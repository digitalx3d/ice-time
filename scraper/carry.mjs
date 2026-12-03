// Carry-forward for rinks that could not be read.
//
// Every run writes data/sessions.json: each source's raw sessions plus the date they were read
// ("asOf"). The cloud refresh publishes that file next to the page, and the next run downloads it
// back. If a rink then refuses us (Ice Den has answered 403 since Dec 2026), its sessions from the
// last good read are reused instead of vanishing, and the page says which rink is behind and since
// when. Only public rink schedules go in the file: no school hours, no favorites, nothing personal.

import fs from 'node:fs';

export const SNAPSHOT_FILE = 'sessions.json';
const FORMAT = 1;

const isDate = (d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d);
const isTimeOrBlank = (t) => t === '' || (typeof t === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(t));

// Only the fields the scrapers produce, and only as plain strings (allDay as a boolean). Anything
// else in a downloaded file is dropped, so a bad file can't put odd values on the page.
const FIELDS = ['rink', 'date', 'day', 'start', 'end', 'time', 'kind', 'type', 'programName', 'ages', 'eligibility',
  'price', 'spots', 'url', 'urlLabel', 'notes', 'series', 'source', 'sourceId'];

function cleanSession(s) {
  if (!s || typeof s !== 'object' || !isDate(s.date) || typeof s.rink !== 'string' || !s.rink) return null;
  const out = {};
  for (const k of FIELDS) out[k] = s[k] == null ? '' : String(s[k]).slice(0, 2000);
  if (!isTimeOrBlank(out.start) || !isTimeOrBlank(out.end)) return null;
  if (!['open', 'clinic', 'camp'].includes(out.kind)) out.kind = 'open';
  if (!['open', 'unclear', 'not-open'].includes(out.eligibility)) out.eligibility = 'unclear';
  if (s.allDay === true) out.allDay = true;
  return out;
}

/** Reads one snapshot file. Returns { [sourceId]: { asOf, sessions } }, or {} if missing or unreadable. */
export function readSnapshot(file, log = () => {}) {
  if (!file || !fs.existsSync(file)) return {};
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!raw || raw.format !== FORMAT || typeof raw.sources !== 'object') throw new Error('not a sessions snapshot');
    const out = {};
    for (const [id, src] of Object.entries(raw.sources)) {
      if (!/^[a-z0-9-]{1,40}$/.test(id) || !src || !isDate(src.asOf) || !Array.isArray(src.sessions)) continue;
      out[id] = { asOf: src.asOf, sessions: src.sessions.map(cleanSession).filter(Boolean) };
    }
    return out;
  } catch (err) {
    log(`  Ignoring ${file}: ${err.message}`);
    return {};
  }
}

/** Several snapshots merged: for each source, the most recent read wins. */
export function mergeSnapshots(list) {
  const out = {};
  for (const snap of list) {
    for (const [id, src] of Object.entries(snap)) {
      if (!out[id] || src.asOf > out[id].asOf) out[id] = src;
    }
  }
  return out;
}

/** The previous sessions still worth showing: anything that hasn't finished yet. */
export function stillAhead(sessions, nowLocal) {
  const today = nowLocal.slice(0, 10);
  return sessions.filter((s) => (s.allDay || !s.end ? s.date >= today : `${s.date}T${s.end}` > nowLocal));
}

export function writeSnapshot(file, { generatedAt, sources }) {
  fs.writeFileSync(file, JSON.stringify({ format: FORMAT, generatedAt, sources }), 'utf8');
  return file;
}
