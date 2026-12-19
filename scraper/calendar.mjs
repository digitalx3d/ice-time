#!/usr/bin/env node
// Builds data/sticktime-calendar.html: one self-contained page (no server, no internet needed)
// that shows the scraped sessions on a week or month calendar.
//
// run.mjs calls writeCalendar() after every scrape, so the page refreshes itself weekly.
// To rebuild the page from an existing CSV without scraping again:
//
//   node scraper/calendar.mjs                       (newest data/sticktime-*.csv)
//   node scraper/calendar.mjs data/sticktime-2026-12-01.csv

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { to24h, addDays, loadSchoolCalendar } from './lib.mjs';

export const CALENDAR_FILE = 'sticktime-calendar.html';

// Rink keys drive colors, filters and short labels in the page, in this order (nearest first).
// Colors: each passes 4.5:1 with white text (detail header) and reads as its own hue next to
// the others; every block also prints the rink's short name, so color is never the only cue.
// Spare colors for rinks 8 to 10: #0369a1 (sky), #854d0e (brown), #475569 (slate).
// code: two letters that go into each session's favorite key (see favKey). Saved stars and shared
// links depend on it, so a rink's code must never change once published; new rinks get new codes.
const RINKS = [
  { key: 'chandler', code: 'ch', color: '#6d28d9', match: /chandler/i, short: 'Chandler', name: 'Ice Den Chandler', place: 'Ice Den Chandler, 7225 W Harrison St, Chandler, AZ' },
  { key: 'tempe', code: 'te', color: '#0f766e', match: /tempe|iceplex|mullett/i, short: 'Tempe', name: 'Mountain America Community Iceplex (Tempe)', place: 'Mountain America Community Iceplex, Tempe, AZ' },
  { key: 'arcadia', code: 'ar', color: '#b45309', match: /arcadia/i, short: 'Arcadia', name: 'AZ Ice Arcadia', place: 'AZ Ice Arcadia, Phoenix, AZ' },
  { key: 'mesa', code: 'me', color: '#3f6212', match: /mesa|coyotes community/i, short: 'Mesa', name: 'Coyotes Community Ice Center (Mesa)', place: 'Coyotes Community Ice Center, 140 N Country Club Dr, Mesa, AZ' },
  { key: 'gilbert', code: 'gi', color: '#1d4ed8', match: /gilbert/i, short: 'Gilbert', name: 'AZ Ice Gilbert', place: 'AZ Ice Gilbert, Gilbert, AZ' },
  { key: 'scottsdale', code: 'sc', color: '#be123c', match: /scottsdale/i, short: 'Scottsdale', name: 'Ice Den Scottsdale', place: 'Ice Den Scottsdale, 9375 E Bell Rd, Scottsdale, AZ' },
  { key: 'peoria', code: 'pe', color: '#a21caf', match: /peoria/i, short: 'Peoria', name: 'AZ Ice Peoria', place: 'AZ Ice Peoria, 15829 N 83rd Ave, Peoria, AZ' },
];

function rinkKey(name) {
  return (RINKS.find((r) => r.match.test(name)) || { key: 'other' }).key;
}

const KIND_CODE = { open: 'o', clinic: 'c', camp: 'k' };

/**
 * Favorite key: the same session gets the same key on every refresh, so stars saved on a phone
 * (and links shared by text) keep pointing at it. Built only from what identifies a session to a
 * person: rink, date, start time and kind. Row order, prices, spots and the booking system's ids
 * play no part. Example: Gilbert stick time Dec 5 at 6:30am is "gi2612050630o".
 * Two sessions in the same rink, slot and kind (rare) both get a digit on the end, in type order.
 */
function favKey(r) {
  const code = (RINKS.find((x) => x.key === r.rk) || { code: 'xx' }).code;
  return code + r.date.slice(2).replace(/-/g, '') + (r.allDay ? 'aday' : r.start.replace(':', '')) + KIND_CODE[r.kind];
}

// Light tint of a rink color for block backgrounds (mixed with white).
function tint(hex, amount = 0.2) {
  const n = parseInt(hex.slice(1), 16);
  const mix = (c) => Math.round(c * amount + 255 * (1 - amount));
  return '#' + [n >> 16, (n >> 8) & 255, n & 255].map((c) => mix(c).toString(16).padStart(2, '0')).join('');
}

function rinkCss() {
  return RINKS.map((r) => `--${r.key}:${r.color};--${r.key}-bg:${tint(r.color)};`).join('');
}

/**
 * School-day timing for one session, from school-calendar.json. null when school doesn't apply:
 * weekends, breaks, holidays and adult-only sessions (those are for a parent, not the boys).
 * Otherwise { bell, release, drive, back, ready, code } in minutes after midnight:
 *   morning session (ends by the bell): back = end + gear off + drive home + shower + drive to
 *     school, the earliest they could be at school. Later than the bell means 'close'.
 *   afternoon session (starts after release): ready = release + drive to the rink + gear on, the
 *     earliest they could be on the ice. Later than the start means 'close'.
 *   anything overlapping school hours is 'during'. All-day entries count as the whole day.
 * drive is that rink's driveMinutes, or the longest one listed for a rink not in the file.
 *
 * schoolTimes and schoolConflict are written in plain old JavaScript on purpose: the page embeds
 * their exact source (toString()), so run.mjs counts and the page filters can never disagree.
 */
export function schoolTimes(s, school) {
  if (!school || s.elig === 'not-open' || s.eligibility === 'not-open') return null;
  var d = s.date, i, k, start = null, end = null;
  for (i = 0; i < school.noSchool.length; i++) if (d >= school.noSchool[i].from && d <= school.noSchool[i].to) return null;
  for (i = 0; i < school.shortDays.length; i++) if (school.shortDays[i].date === d) { start = school.shortDays[i].start; end = school.shortDays[i].end; }
  if (start === null) {
    var wd = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(d + 'T00:00:00Z').getUTCDay()];
    if (school.normalDays.weekdays.indexOf(wd) < 0) return null;
    start = school.normalDays.start; end = school.normalDays.end;
  }
  function m(t) { var p = t.split(':'); return Number(p[0]) * 60 + Number(p[1]); }
  var tr = school.travel, dm = tr.driveMinutes, drive = dm[s.rink];
  if (typeof drive !== 'number') { drive = 0; for (k in dm) if (dm[k] > drive) drive = dm[k]; }
  var a = s.allDay || !s.start ? 0 : m(s.start), b = s.allDay || !s.end ? 24 * 60 : m(s.end);
  var r = { bell: m(start), release: m(end), drive: drive, back: null, ready: null, code: '' };
  if (a < r.release && b > r.bell) r.code = 'during';
  else if (b <= r.bell) {
    r.back = b + tr.gearOffMinutes + drive + tr.showerMinutes + tr.homeToSchoolMinutes;
    if (r.back > r.bell) r.code = 'close';
  } else {
    r.ready = r.release + drive + tr.gearOnMinutes;
    if (r.ready > a) r.code = 'close';
  }
  return r;
}

/**
 * Does a session clash with school? '' = no, 'during' = overlaps school hours, 'close' = outside
 * school hours but they can't get there (or back to school) in time; see schoolTimes.
 * opts.during switches the check on; opts.close adds the travel check.
 */
export function schoolConflict(s, school, opts) {
  if (!opts || !opts.during) return '';
  var r = schoolTimes(s, school);
  if (!r || !r.code || (r.code === 'close' && !opts.close)) return '';
  return r.code;
}

// "6:30am-7:30am" -> { start: "06:30", end: "07:30" }
function splitTimeRange(text) {
  const [a, b] = String(text || '').split('-');
  return { start: to24h(a || '') || '00:00', end: to24h(b || '') || null };
}

function addMinutes(hhmm, n) {
  const [h, m] = hhmm.split(':').map(Number);
  const t = Math.min(h * 60 + m + n, 23 * 60 + 59);
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
}

// Session objects from the scrapers (or rows rebuilt from the CSV) to the compact shape the page uses.
export function toCalendarRows(sessions) {
  const rows = sessions.map((s, i) => {
    const allDay = s.allDay === true || /^all day$/i.test(String(s.time || '').trim());
    const range = splitTimeRange(s.time);
    const start = allDay ? '' : s.start || range.start;
    const end = allDay ? '' : s.end || range.end || addMinutes(start, 60);
    return {
      id: `${s.source || 'row'}-${s.sourceId || i}-${s.date}-${start || 'allday'}`.replace(/[^A-Za-z0-9_.-]/g, '_'),
      rink: s.rink,
      rk: rinkKey(s.rink),
      date: s.date,
      start,
      end,
      allDay,
      kind: s.kind === 'clinic' || s.kind === 'camp' ? s.kind : 'open',
      series: s.series || '',
      type: s.type,
      program: s.programName || '',
      ages: String(s.ages || '').replace(/^(YES|NO|UNCLEAR):\s*/, ''),
      elig: s.eligibility || 'open',
      price: s.price || '',
      spots: s.spots || '',
      url: /^https?:\/\//.test(s.url || '') ? s.url : '',
      urlLabel: s.urlLabel || '',
      notes: s.notes || '',
    };
  });
  const byKey = new Map();
  for (const r of rows) {
    r.fav = favKey(r);
    byKey.set(r.fav, [...(byKey.get(r.fav) || []), r]);
  }
  for (const group of byKey.values()) {
    if (group.length < 2) continue;
    const label = (r) => `${r.type}|${r.program}|${r.end}`;
    group.sort((a, b) => (label(a) < label(b) ? -1 : label(a) > label(b) ? 1 : 0)).forEach((r, n) => (r.fav += String(n + 1)));
  }
  return rows;
}

export function buildCalendarHtml({ sessions, generatedAt, start, end, kidAge = 13, gaps = [], school = null, carried = [] }) {
  const payload = {
    generatedAt, // "YYYY-MM-DDTHH:MM:SS" Arizona local
    start,
    end,
    kidAge,
    gaps,
    school,
    carried, // [{ who, asOf, count }] rinks that couldn't be read; their sessions are from asOf
    rinks: RINKS.map(({ key, short, name, place }) => ({ key, short, name, place })),
    sessions: toCalendarRows(sessions),
  };
  // Keep "</script>" and friends from ever closing the data block early.
  const json = JSON.stringify(payload).replace(/</g, '\\u003c').replace(/\u2028|\u2029/g, ' ');
  return TEMPLATE.replace('/*__RINK_CSS__*/', () => rinkCss())
    .replace('/*__SCHOOL_TIMES_FN__*/', () => schoolTimes.toString())
    .replace('/*__SCHOOL_FN__*/', () => schoolConflict.toString())
    .replace('/*__DATA__*/', () => json);
}

export function writeCalendar(outDir, opts) {
  const file = path.join(outDir, CALENDAR_FILE);
  fs.writeFileSync(file, buildCalendarHtml(opts), 'utf8');
  return file;
}

// ---------- standalone: rebuild from a CSV ----------

function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') (cell += '"'), i++;
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') row.push(cell), (cell = '');
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell), rows.push(row), (row = []), (cell = '');
    } else cell += c;
  }
  if (cell || row.length) row.push(cell), rows.push(row);
  return rows.filter((r) => r.length > 1);
}

function sessionsFromCsv(file) {
  const [header, ...body] = parseCsv(fs.readFileSync(file, 'utf8'));
  const col = (name) => header.indexOf(name);
  const idx = {
    rink: col('Rink'),
    date: col('Date'),
    time: col('Start-End'),
    type: col('Session type'),
    ages: col('Ages / eligibility'),
    price: col('Price'),
    spots: col('Spots left'),
    url: col('Booking URL'),
    notes: col('Notes'),
    eligibility: col('Eligibility status'),
    kindLabel: col('Kind'),
    series: col('Camp or package'),
    programName: col('Program'),
  };
  return body.map((r) => {
    const s = Object.fromEntries(Object.entries(idx).map(([k, i]) => [k, i > -1 ? r[i] : '']));
    s.kind = /clinic/i.test(s.kindLabel) ? 'clinic' : /camp/i.test(s.kindLabel) ? 'camp' : 'open';
    s.urlLabel = /event-registration|\/products\/|register\/form/.test(s.url) ? 'Book' : /calendar/.test(s.url) ? 'View on calendar' : 'Session page';
    return s;
  });
}

// ---------- the page ----------

const TEMPLATE = String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Stick time calendar</title>
<meta name="robots" content="noindex, nofollow">
<style>
:root{
  /*__RINK_CSS__*/
  --other:#4b5563;  --other-bg:#e5e7eb;
  --ink:#111827; --muted:#4b5563; --line:#e5e7eb; --line-strong:#d1d5db;
  --bg:#ffffff; --panel:#f9fafb; --today:#fff7d6; --now:#dc2626; --focus:#2563eb;
  --hour:56px; --timecol:52px; --daycol:minmax(118px,1fr);
}
*{box-sizing:border-box}
html,body{margin:0;height:100%}
body{font:15px/1.4 system-ui,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;color:var(--ink);background:var(--bg);
  display:flex;flex-direction:column;height:100dvh;-webkit-text-size-adjust:100%}
button,input{font:inherit;color:inherit}
:focus-visible{outline:3px solid var(--focus);outline-offset:2px}
.sr{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}

header.top{padding:10px 14px 8px;border-bottom:1px solid var(--line);background:var(--bg)}
.bar{display:flex;flex-wrap:wrap;align-items:center;gap:8px 10px}
h1{font-size:17px;margin:0 8px 0 0;white-space:nowrap}
.nav{display:flex;align-items:center;gap:6px}
.btn{border:1px solid var(--line-strong);background:#fff;color:var(--ink);border-radius:8px;padding:6px 12px;min-height:36px;cursor:pointer}
.btn:hover{background:var(--panel)}
.btn[disabled]{opacity:.4;cursor:default}
.icon{width:36px;padding:0;font-size:18px;line-height:1}
.range{font-weight:600;min-width:12ch}
.seg{display:inline-flex;border:1px solid var(--line-strong);border-radius:8px;overflow:hidden;margin-left:auto}
.seg button{border:0;background:#fff;padding:6px 14px;min-height:36px;cursor:pointer}
.seg button[aria-pressed="true"]{background:var(--ink);color:#fff}
.fbox{margin-top:8px;font-size:14px}
.fbox>summary{cursor:pointer;min-height:36px;display:flex;align-items:center;gap:8px;font-weight:600;list-style:none;
  border:1px solid var(--line-strong);border-radius:8px;padding:6px 12px}
.fbox>summary::-webkit-details-marker{display:none}
.fbox>summary::after{content:"";margin-left:auto;width:8px;height:8px;border-right:2px solid var(--muted);border-bottom:2px solid var(--muted);transform:rotate(45deg) translateY(-2px)}
.fbox[open]>summary::after{transform:rotate(-135deg) translateY(-2px)}
.fsum-sub{font-weight:400;color:var(--muted)}
.filters{display:flex;flex-wrap:wrap;gap:2px 16px;align-items:center;margin-top:6px}
.filters label{display:inline-flex;align-items:center;gap:6px;cursor:pointer;min-height:32px}
.filters input{width:18px;height:18px;margin:0;accent-color:var(--ink);flex:none}
.filters .lbl{white-space:nowrap}
.sw{width:14px;height:14px;border-radius:4px;display:inline-block;flex:none}
.count{color:var(--muted)}
.quick{display:inline-flex;gap:6px}
.quick .btn{min-height:32px;padding:3px 10px;font-size:13px}
.toggles{border-top:1px solid var(--line);padding-top:4px}
.toggles .lbl{white-space:normal}
.toggles label.sub{padding-left:24px}
.toggles label[aria-disabled="true"]{opacity:.5;cursor:default}
.hiddennote{margin-top:6px;font-size:13px;color:var(--muted)}
.hiddennote:empty{display:none}
.banner{margin-top:8px;padding:8px 10px;border-radius:8px;background:#fef3c7;color:#78350f;font-size:14px}
.banner.carry p{margin:0}
.banner.carry p+p{margin-top:4px}
.filters label[aria-disabled="true"],.filters .quick .btn[disabled]{opacity:.5;cursor:default}
.favtoggle{border-bottom:1px solid var(--line);padding-bottom:4px}
.favtoggle .lbl{font-weight:600}

/* ---- favorites ---- */
.star{display:inline-block;width:1em;height:1em;flex:none;vertical-align:-.12em}
.star path{fill:var(--star);stroke:var(--star-edge);stroke-width:1.6;stroke-linejoin:round}
.star.off path{fill:none;stroke:currentColor}
:root{--star:#f59e0b;--star-edge:#92400e}
/* Star toggle in a week card's top-right corner. The card body and the star are sibling buttons
   (a button inside a button is invalid and breaks screen readers). */
.evstar{position:absolute;top:0;right:0;z-index:1;width:26px;height:26px;margin:0;padding:4px;border:0;border-radius:0 6px 0 6px;
  background:none;color:var(--muted);display:flex;align-items:flex-start;justify-content:flex-end;font-size:14px;line-height:1;cursor:pointer}
.evstar:hover{background:rgba(255,255,255,.7)}
.evstar:focus-visible{outline-offset:-3px}
.evstar .star.off path{stroke-width:1.8}
.ev .t{padding-right:16px}
/* Touch screens: a 32px target, and no star at all on cards too narrow or short to hold one without
   crowding the title (the details popup still has the full-size star button). */
@media (pointer:coarse){
  .evstar{width:32px;height:32px;padding:5px}
  @container (max-width:76px) or (max-height:31px){
    .evstar{display:none}
    .ev .t{padding-right:0}
  }
}
.toast{position:fixed;left:50%;bottom:calc(16px + env(safe-area-inset-bottom,0px));z-index:30;transform:translate(-50%,8px);max-width:calc(100vw - 32px);
  background:var(--ink);color:#fff;padding:8px 16px;border-radius:999px;font-size:14px;font-weight:600;box-shadow:0 6px 20px rgba(0,0,0,.25);
  display:flex;align-items:center;gap:8px;opacity:0;transition:opacity .15s,transform .15s;pointer-events:none}
.toast.on{opacity:1;transform:translate(-50%,0)}
.toast:empty{display:none}
.chip .star{font-size:11px;margin-right:3px}
.mo .dots i.fav{width:11px;height:11px;border-radius:0;margin:-1px -1px 0;clip-path:polygon(50% 0,61% 35%,98% 35%,68% 57%,79% 91%,50% 70%,21% 91%,32% 57%,2% 35%,39% 35%)}
.mo .dots i.fav.coached{box-shadow:none;background:var(--c)}
.favbar{margin-top:8px;padding:8px 10px;border-radius:8px;background:#fffbeb;border:1px solid #fcd34d;font-size:14px;color:#451a03}
.favbar .row{display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px}
.favbar .msg{flex:1 1 180px;min-width:0}
.favbar .btn{min-height:36px;font-size:14px;padding:4px 12px}
.favbar .btn.primary{background:var(--ink);color:#fff;border-color:var(--ink)}
.favbar .btn.primary:hover{background:#000}
.favbar .gone,.favbar .status{margin-top:4px;font-size:13px;color:#78350f}
.favbar .status:empty{display:none}
.favbar input.link{width:100%;margin-top:6px;padding:6px 8px;border:1px solid var(--line-strong);border-radius:6px;font-size:14px}
.weekmsg .btn{display:block;margin:8px auto 0;color:var(--ink)}
.d-title{display:flex;align-items:flex-start;gap:8px}
.d-title .star{font-size:20px;margin-top:3px}
.favbtn{display:flex;width:100%;align-items:center;justify-content:center;gap:8px;min-height:48px;margin-bottom:10px;border-radius:10px;
  border:2px solid #b45309;background:#fff;color:#78350f;font-size:16px;font-weight:700;cursor:pointer}
.favbtn .star{font-size:20px}
.favbtn[aria-pressed="true"]{background:#fffbeb}
.favbtn:hover{background:#fef3c7}

main{flex:1;min-height:0;overflow:auto;position:relative;-webkit-overflow-scrolling:touch}
/* main is only ever focused by script or by Safari after a tap (never by Tab), so no ring around the whole calendar. */
main:focus{outline:none}

/* ---- week ---- */
.wk{display:grid;grid-template-columns:var(--timecol) repeat(7,var(--daycol));min-width:max-content}
.wk .corner{position:sticky;top:0;left:0;z-index:4;background:var(--bg);border-bottom:1px solid var(--line-strong)}
.wk .dh{position:sticky;top:0;z-index:3;background:var(--bg);border-bottom:1px solid var(--line-strong);border-left:1px solid var(--line);
  padding:6px 4px;text-align:center;font-size:13px;line-height:1.2}
.wk .dh b{display:block;font-size:18px}
.wk .dh.is-today{background:var(--today)}
.wk .dh.is-today b{color:#b91c1c}
.wk .dh.out{color:#6b7280}
.wk .times{position:sticky;left:0;z-index:2;background:var(--bg);height:calc(var(--hours)*var(--hour))}
.wk .times span{position:absolute;right:6px;transform:translateY(-50%);font-size:11px;color:var(--muted);white-space:nowrap}
.wk .times span:first-child{transform:none}
.wk .col{position:relative;height:calc(var(--hours)*var(--hour));border-left:1px solid var(--line);
  background-image:repeating-linear-gradient(to bottom,var(--line) 0 1px,transparent 1px var(--hour))}
.wk .col.is-today{background-color:#fffbea}
.wk .col.out{background-color:#f3f4f6}
.now{position:absolute;left:0;right:0;height:2px;background:var(--now);z-index:2;pointer-events:none}
.now::before{content:"";position:absolute;left:-5px;top:-4px;width:10px;height:10px;border-radius:50%;background:var(--now)}

.ev{position:absolute;z-index:1;border-left:4px solid var(--c);background:var(--cbg);color:var(--ink);border-radius:6px;
  overflow:hidden;font-size:12px;line-height:1.25;box-shadow:0 0 0 1px #fff;container-type:size}
.ev-open{display:flex;flex-direction:column;justify-content:flex-start;align-items:stretch;width:100%;height:100%;margin:0;border:0;border-radius:0;
  background:none;color:inherit;font:inherit;padding:3px 5px;text-align:left;cursor:pointer}
.ev-open:focus-visible{outline-offset:-3px}
.ev:hover{filter:brightness(.96);z-index:3}
.ev:focus-within{z-index:3}
.ev .t{font-weight:700;display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ev .s{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ev.adult{background:repeating-linear-gradient(135deg,#eef0f3 0 6px,#e4e7eb 6px 12px);color:#4b5563;border-left-color:#9ca3af}
/* Clinics and camps: white card with a dashed outline in the rink color, plus a label pill. */
.ev.coached,.chip.coached{background:#fff;box-shadow:inset 0 0 0 2px var(--cbg);outline:1.5px dashed var(--c);outline-offset:-2px}
.pill{display:inline-block;font-size:10px;font-weight:700;letter-spacing:.02em;line-height:1;padding:2px 5px;border-radius:999px;background:var(--c);color:#fff;
  margin-right:4px;vertical-align:1px}
.wk .adc{position:sticky;left:0;z-index:2;background:var(--bg);font-size:11px;color:var(--muted);text-align:right;padding:4px 6px 4px 0;border-bottom:1px solid var(--line-strong)}
.wk .ad{border-left:1px solid var(--line);border-bottom:1px solid var(--line-strong);padding:3px;display:flex;flex-direction:column;gap:3px;min-width:0}
/* width 0 plus min-width 100%: long camp names fill the day but never widen its column. */
.wk .ad .chip{font-size:11px;width:0;min-width:100%}
.ev.past{opacity:.5}
.ev.full .sp{color:#b91c1c;font-weight:700}
.empty{position:sticky;left:0;padding:24px;color:var(--muted)}
.weekmsg{position:absolute;top:70px;left:50%;transform:translateX(-50%);z-index:3;background:#fff;border:1px solid var(--line-strong);
  border-radius:10px;padding:10px 14px;color:var(--muted);font-size:14px;max-width:90%;text-align:center}

/* ---- month ---- */
.mo{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));border-top:1px solid var(--line)}
.mo .wd{padding:6px;font-size:12px;font-weight:600;color:var(--muted);text-align:center;border-bottom:1px solid var(--line-strong);
  position:sticky;top:0;background:var(--bg);z-index:2}
.mo .cell{min-height:118px;border-right:1px solid var(--line);border-bottom:1px solid var(--line);padding:4px;display:flex;flex-direction:column;gap:3px;min-width:0}
.mo .cell.other{background:var(--panel)}
.mo .cell.out{background:#f3f4f6}
.mo .cell.is-today{background:var(--today)}
.mo .dnum{border:0;background:none;padding:2px 4px;border-radius:6px;text-align:left;cursor:pointer;font-weight:700;font-size:13px;
  display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.mo .dnum:hover{background:#eef2ff}
.mo .other .dnum{color:#4b5563}
.mo .dots{display:none;gap:3px;flex-wrap:wrap}
.mo .dots i{width:8px;height:8px;border-radius:50%;background:var(--c)}
.mo .dots i.adult{background:#9ca3af}
.mo .dots i.coached{background:#fff;box-shadow:inset 0 0 0 2px var(--c)}
.chip{border:0;border-left:3px solid var(--c);background:var(--cbg);border-radius:4px;padding:2px 5px;font-size:12px;text-align:left;cursor:pointer;
  white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0;color:var(--ink)}
.chip.adult{background:#eceef1;color:#4b5563;border-left-color:#9ca3af}
.chip.past{opacity:.5}
.more{border:0;background:none;color:var(--muted);font-size:12px;text-align:left;cursor:pointer;padding:0 5px}

footer{border-top:1px solid var(--line);padding:6px 14px;font-size:12px;color:var(--muted);background:var(--bg)}
footer .stale{color:#92400e;font-weight:600}
footer details{display:inline}
footer summary{display:inline;cursor:pointer;text-decoration:underline}
footer ul{margin:6px 0;padding-left:18px;max-height:30vh;overflow:auto}

/* ---- detail dialog ---- */
dialog{border:0;padding:0;border-radius:14px;width:min(520px,calc(100vw - 24px));max-height:calc(100dvh - 24px);box-shadow:0 20px 60px rgba(0,0,0,.3)}
dialog::backdrop{background:rgba(17,24,39,.45)}
.d-head{background:var(--c);color:#fff;padding:14px 48px 12px 18px;position:relative}
.d-head.adult{background:#4b5563}
.d-rink{font-size:14px;font-weight:600;opacity:.95}
.d-head h2{margin:2px 0 0;font-size:22px;line-height:1.2}
.d-when{margin-top:4px;font-size:15px}
.d-kind{display:inline-block;margin-top:6px;font-size:12px;font-weight:700;padding:2px 8px;border-radius:999px;background:#fff;color:var(--c)}
.warn.school{background:#fef3c7;color:#78350f}
.d-close{position:absolute;top:8px;right:8px;width:40px;height:40px;border-radius:50%;border:0;background:rgba(255,255,255,.18);color:#fff;font-size:22px;cursor:pointer}
.d-close:hover{background:rgba(255,255,255,.3)}
.d-body{padding:14px 18px 18px}
.callout{background:#fff1e0;border:2px solid #b45309;color:#5b2a05;border-radius:10px;padding:10px 12px;margin-bottom:12px;font-size:15px}
.callout a{color:#5b2a05;font-weight:800;font-size:18px;white-space:nowrap}
.warn{background:#f3f4f6;border-radius:10px;padding:8px 12px;margin-bottom:12px;font-size:14px}
dl{display:grid;grid-template-columns:max-content 1fr;gap:6px 14px;margin:0 0 14px}
dt{color:var(--muted);font-size:14px}
dd{margin:0;font-weight:600}
dd.full{color:#b91c1c}
.notes{margin:0 0 14px;padding-left:18px;font-size:14px;color:#374151}
.notes li{margin:2px 0}
.book{display:block;text-align:center;background:var(--ink);color:#fff;text-decoration:none;font-size:18px;font-weight:700;border-radius:10px;padding:14px;margin-bottom:10px}
.book:hover{background:#000}
.book.alt{background:#fff;color:var(--ink);border:2px solid var(--ink)}
.adds{display:flex;gap:8px;flex-wrap:wrap}
.adds .btn{flex:1 1 180px;text-align:center;text-decoration:none;display:inline-flex;align-items:center;justify-content:center;min-height:44px}
.fine{font-size:12px;color:var(--muted);margin:10px 0 0}

@media (max-width:640px){
  :root{--hour:52px;--timecol:44px;--daycol:minmax(104px,1fr)}
  header.top{padding:8px 10px 6px}
  h1{font-size:16px;flex:1}
  .seg{order:2;margin-left:auto}
  .nav{order:3;flex-basis:100%}
  .range{min-width:0;font-size:14px}
  .rinkf{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 10px;font-size:13px}
  .rinkf .quick{grid-column:1/-1}
  .toggles{font-size:13px;display:grid;grid-template-columns:1fr}
  .mo .cell{min-height:64px;padding:3px}
  .mo .chip,.mo .more{display:none}
  .mo .dots{display:flex}
  .mo .dnum{flex-direction:column;align-items:flex-start;width:100%;height:100%}
  footer{padding:6px 10px}
}
@media print{header.top .nav,header.top .seg{display:none}main{overflow:visible}}
</style>
</head>
<body>
<header class="top">
  <div class="bar">
    <h1>Stick time calendar</h1>
    <div class="nav">
      <button class="btn" id="todayBtn" type="button">Today</button>
      <button class="btn icon" id="prevBtn" type="button" aria-label="Previous week">&#8249;</button>
      <button class="btn icon" id="nextBtn" type="button" aria-label="Next week">&#8250;</button>
      <span class="range" id="rangeLabel" aria-live="polite"></span>
    </div>
    <div class="seg" role="group" aria-label="Calendar view">
      <button type="button" id="weekBtn" aria-pressed="true">Week</button>
      <button type="button" id="monthBtn" aria-pressed="false">Month</button>
    </div>
  </div>
  <details class="fbox" id="fbox" open>
    <summary><span>Filters</span> <span class="fsum-sub" id="fsum"></span></summary>
    <div class="filters rinkf" id="rinkFilters" role="group" aria-label="Rinks"></div>
    <div class="filters toggles" id="toggles" role="group" aria-label="What to show"></div>
  </details>
  <div class="hiddennote" id="hiddenNote" aria-live="polite"></div>
  <div class="favbar" id="favBar" hidden></div>
  <div class="banner" id="banner" hidden></div>
  <div class="banner carry" id="carryNote" hidden></div>
</header>
<main id="main" tabindex="-1"></main>
<footer id="foot"></footer>

<dialog id="dlg" aria-labelledby="dTitle"></dialog>
<div class="toast" id="toast" role="status" aria-live="polite"></div>

<script id="data" type="application/json">/*__DATA__*/</script>
<script>
(function(){
"use strict";
var D = JSON.parse(document.getElementById('data').textContent);
var RINK = {}; D.rinks.forEach(function(r){ RINK[r.key] = r; });
var DAYS = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
var DAYS_LONG = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
var MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
var MONTHS_LONG = ['January','February','March','April','May','June','July','August','September','October','November','December'];
var $ = function(id){ return document.getElementById(id); };

// ---------- dates (all as "YYYY-MM-DD" strings, Arizona local, UTC-7 all year) ----------
function azNow(){ return new Date(Date.now() - 7*3600*1000).toISOString(); }
function d2(iso){ return new Date(iso + 'T00:00:00Z'); }
function iso(d){ return d.toISOString().slice(0,10); }
function addDays(s, n){ var d = d2(s); d.setUTCDate(d.getUTCDate()+n); return iso(d); }
function weekStart(s){ return addDays(s, -d2(s).getUTCDay()); }
function monthStart(s){ return s.slice(0,8) + '01'; }
function addMonths(s, n){ var d = d2(monthStart(s)); d.setUTCMonth(d.getUTCMonth()+n); return iso(d); }
function mins(hhmm){ var p = hhmm.split(':'); return (+p[0])*60 + (+p[1]); }
function fmtTime(hhmm){ var m = mins(hhmm), h = Math.floor(m/60), mm = m%60, ap = h >= 12 ? 'pm' : 'am'; h = h%12 || 12;
  return h + (mm ? ':' + String(mm).padStart(2,'0') : '') + ap; }
function fmtTimeFull(hhmm){ var m = mins(hhmm), h = Math.floor(m/60), ap = h >= 12 ? 'pm' : 'am'; h = h%12 || 12;
  return h + ':' + String(m%60).padStart(2,'0') + ap; }
function fmtShort(s){ var d = d2(s); return MONTHS[d.getUTCMonth()] + ' ' + d.getUTCDate(); }
function fmtLong(s){ var d = d2(s); return DAYS_LONG[d.getUTCDay()] + ', ' + MONTHS_LONG[d.getUTCMonth()] + ' ' + d.getUTCDate(); }

var NOW = azNow(), TODAY = NOW.slice(0,10), NOW_MIN = mins(NOW.slice(11,16));
var STALE_DAYS = 5;

// ---------- data prep ----------
// School check, shared with run.mjs (same function, embedded at build time).
var schoolTimes = /*__SCHOOL_TIMES_FN__*/;
var schoolConflict = /*__SCHOOL_FN__*/;

var S = D.sessions.map(function(s){
  s.adult = s.elig === 'not-open';
  s.kind = s.kind || 'open';
  s.coached = s.kind !== 'open';
  s.past = s.date < TODAY || (s.date === TODAY && !s.allDay && mins(s.end) <= NOW_MIN);
  s.title = titleFor(s);
  s.noOnline = /no online sign-up/i.test(s.notes);
  var ph = s.notes.match(/\(?\b(\d{3})\)?[-. ]?(\d{3})-(\d{4})\b/);
  s.phone = ph ? ph[1] + '-' + ph[2] + '-' + ph[3] : '';
  var sp = s.spots.match(/^(\d+) of (\d+)/);
  s.full = (sp && +sp[1] === 0) || /full/i.test(s.spots);
  // What the school filters would say with both switches on: '' | 'during' | 'close'.
  s.school = schoolConflict(s, D.school, { during: true, close: true });
  return s;
});
function shortPrice(p){ return (p || '').replace(/\.00$/, ''); }
var KIND_LABEL = { clinic: 'Clinic', camp: 'Camp' };
function cleanProgram(p){
  return (p || '').replace(/^(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{4}\s*-\s*/i, '')
    .replace(/^\d{4}\s+/, '').replace(/\s+/g, ' ').trim();
}
function titleFor(s){
  if (s.kind !== 'open') return cleanProgram(s.program) || s.type || KIND_LABEL[s.kind];
  var t = s.type || 'Session';
  if (/shooter/i.test(t)) return 'Shooters ' + shortPrice(s.price);
  if (/stick and puck/i.test(t)) return 'Stick and puck';
  if (/^youth stick time/i.test(t)) return 'Youth stick time';
  if (/^stick time/i.test(t)) return 'Stick time';
  if (/pickup|open hockey/i.test(t)) return 'Open hockey';
  if (/flow hockey/i.test(t)) return 'Flow hockey';
  return t;
}
function spotsShort(s){
  if (!s.spots || /not shown/i.test(s.spots)) return '';
  if (/full/i.test(s.spots)) return 'Full';
  var m = s.spots.match(/^(\d+) of (\d+)/);
  if (m) return +m[1] === 0 ? 'Full' : m[1] + ' left';
  return s.spots;
}

var allDates = S.map(function(s){ return s.date; }).sort();
var FIRST = D.start || allDates[0] || TODAY;
var LAST = D.end || allDates[allDates.length-1] || TODAY;
if (allDates.length && allDates[allDates.length-1] > LAST) LAST = allDates[allDates.length-1];

// Hour span of the grid: earliest start to latest end across everything, so toggling never reflows.
var TIMED = S.filter(function(s){ return !s.allDay; });
var minM = 6*60, maxM = 22*60;
if (TIMED.length){
  minM = Math.min.apply(null, TIMED.map(function(s){ return mins(s.start); }));
  maxM = Math.max.apply(null, TIMED.map(function(s){ return mins(s.end); }));
}
var H0 = Math.max(0, Math.floor(minM/60)), H1 = Math.min(24, Math.ceil(maxM/60));
if (H1 - H0 < 6) H1 = Math.min(24, H0 + 6);

// ---------- state ----------
var store = {
  get: function(k, d){ try { var v = localStorage.getItem('sticktime.' + k); return v == null ? d : JSON.parse(v); } catch(e){ return d; } },
  set: function(k, v){ try { localStorage.setItem('sticktime.' + k, JSON.stringify(v)); } catch(e){} }
};
var state = {
  view: store.get('view', 'week'),
  rinks: store.get('rinks', {}),            // missing key = shown, so new rinks start switched on
  adult: store.get('adult', false),
  clinics: store.get('clinics', false),
  schoolDuring: store.get('schoolDuring', true),
  schoolClose: store.get('schoolClose', true),
  anchor: TODAY < FIRST ? FIRST : TODAY > LAST ? LAST : TODAY
};
if (state.view !== 'week' && state.view !== 'month') state.view = 'week';
if (!state.rinks || typeof state.rinks !== 'object') state.rinks = {};

// ---------- favorites ----------
// Each session carries a key built from rink, date, start time and kind (see favKey in
// calendar.mjs), so a star saved today still finds its session after the next refresh.
var KEY_RE = /^[a-z]{2}\d{6}(?:\d{4}|aday)[ock]\d?$/;
function cleanKeys(list){
  var seen = {};
  return (Array.isArray(list) ? list : []).filter(function(k){
    if (typeof k !== 'string' || !KEY_RE.test(k) || seen[k]) return false;
    seen[k] = true; return true;
  }).slice(0, 200);
}
function keyDate(k){ return '20' + k.slice(2,4) + '-' + k.slice(4,6) + '-' + k.slice(6,8); }
var BY_KEY = {}; S.forEach(function(s){ BY_KEY[s.fav] = s; });
// Past stars drop off quietly; stars for sessions no longer listed stay until their date passes.
var FAVS = {};
cleanKeys(store.get('favs', [])).forEach(function(k){ if (keyDate(k) >= TODAY) FAVS[k] = true; });
function saveFavs(){ store.set('favs', Object.keys(FAVS)); }
saveFavs();
state.favOnly = store.get('favOnly', false) === true;
// A shared link (#picks=key.key.key) shows someone else's picks until added or closed.
state.shared = null;
(function(){
  var m = location.hash.match(/(?:^#|&)picks=([a-z0-9.]*)/);
  if (m) state.shared = cleanKeys(m[1].split('.')).filter(function(k){ return keyDate(k) >= TODAY; });
})();
function isFav(s){ return !!FAVS[s.fav]; }
function toggleFav(s){
  if (FAVS[s.fav]) delete FAVS[s.fav]; else FAVS[s.fav] = true;
  saveFavs();
}
function upcoming(s){ return !s.past; }
function keysListedUpcoming(keys){ return keys.filter(function(k){ return BY_KEY[k] && upcoming(BY_KEY[k]); }); }
function keysGone(keys){ return keys.filter(function(k){ return !BY_KEY[k] && keyDate(k) >= TODAY; }); }
function sharedSet(){ var o = {}; (state.shared || []).forEach(function(k){ o[k] = true; }); return o; }
var SHARED = {};

// Hidden by a school switch right now?
function schoolHidden(s){
  if (!D.school || !state.schoolDuring || !s.school) return false;
  return s.school === 'during' || state.schoolClose;
}
// Everything except the school switches (used for counting what those switches hide).
function passesOther(s, ignoreRink){
  return (ignoreRink || state.rinks[s.rk] !== false) && (state.adult || !s.adult) && (state.clinics || !s.coached);
}
// Shared picks and Favorites only both override every other filter: a star means "show me this".
function visible(s){
  if (state.shared) return !!SHARED[s.fav];
  if (state.favOnly) return isFav(s);
  return passesOther(s) && !schoolHidden(s);
}

// ---------- filters / legend ----------
var RINK_LIST = D.rinks.concat([{ key: 'other', short: 'Other' }]).filter(function(r){
  return S.some(function(s){ return s.rk === r.key; });
});
var countEls = {};
function el0(tag, cls, text){ var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
function checkbox(labelText, checked, onChange, opts){
  opts = opts || {};
  var lab = el0('label', opts.cls || null);
  var cb = el0('input'); cb.type = 'checkbox'; cb.checked = checked;
  cb.addEventListener('change', function(){ onChange(cb.checked); });
  lab.append(cb);
  if (opts.swatch){ var sw = el0('span', 'sw'); sw.style.background = 'var(--' + opts.swatch + ')'; lab.append(sw); }
  lab.append(el0('span', 'lbl', labelText));
  if (opts.count){ var c = el0('span', 'count'); lab.append(c); countEls[opts.count] = c; }
  return { label: lab, input: cb };
}
var rinkBoxes = {}, closeBox = null, favBox = null, quickBtns = [];
function buildFilters(){
  var box = $('rinkFilters'); box.textContent = '';
  // Favorites only sits first: when it is on, everything below it is paused.
  favBox = checkbox('Favorites only', state.favOnly, function(v){ setFavOnly(v); }, { count: '_favs' });
  favBox.label.insertBefore(starIcon(true), favBox.label.children[1]);
  var fwrap = el0('div', 'filters favtoggle'); fwrap.append(favBox.label);
  $('fbox').insertBefore(fwrap, box);
  RINK_LIST.forEach(function(r){
    var c = checkbox(r.short, state.rinks[r.key] !== false, function(v){ state.rinks[r.key] = v; store.set('rinks', state.rinks); render(); },
      { swatch: r.key, count: r.key });
    rinkBoxes[r.key] = c.input; box.append(c.label);
  });
  var quick = el0('span', 'quick');
  [['All rinks', true], ['None', false]].forEach(function(p){
    var b = el0('button', 'btn', p[0]); b.type = 'button';
    b.addEventListener('click', function(){
      RINK_LIST.forEach(function(r){ state.rinks[r.key] = p[1]; rinkBoxes[r.key].checked = p[1]; });
      store.set('rinks', state.rinks); render();
    });
    quick.append(b); quickBtns.push(b);
  });
  box.append(quick);

  var tg = $('toggles'); tg.textContent = '';
  if (D.school){
    var during = checkbox('Hide sessions during school', state.schoolDuring, function(v){
      state.schoolDuring = v; store.set('schoolDuring', v); syncClose(); render();
    });
    closeBox = checkbox('Hide sessions too close to school (counts each rink\'s drive, gear and shower time)', state.schoolClose, function(v){
      state.schoolClose = v; store.set('schoolClose', v); render();
    }, { cls: 'sub' });
    tg.append(during.label, closeBox.label);
  }
  var nCoached = S.filter(function(s){ return s.coached; }).length;
  tg.append(checkbox('Show clinics and camps', state.clinics, function(v){ state.clinics = v; store.set('clinics', v); render(); },
    { count: '_clinics' }).label);
  tg.append(checkbox('Show adult-only', state.adult, function(v){ state.adult = v; store.set('adult', v); render(); },
    { count: '_adult' }).label);
  countEls._clinics.textContent = '(' + nCoached + ')';
  countEls._adult.textContent = '(' + S.filter(function(s){ return s.adult; }).length + ')';

  syncClose();
  // Phones: start folded so the calendar gets the screen; wider screens: start open.
  if (window.matchMedia && window.matchMedia('(max-width: 640px)').matches) $('fbox').open = false;
}
// "Too close" only makes sense on top of "during school", so it greys out when that is off.
// Favorites only (or a shared link) pauses every other switch, so they all grey out then.
function syncClose(){
  var paused = state.favOnly || !!state.shared;
  if (favBox){ favBox.input.disabled = !!state.shared; favBox.label.setAttribute('aria-disabled', String(!!state.shared)); }
  Array.prototype.forEach.call(document.querySelectorAll('#rinkFilters input, #toggles input'), function(i){
    var off = paused || (closeBox && i === closeBox.input && !state.schoolDuring);
    i.disabled = off; i.closest('label').setAttribute('aria-disabled', String(off));
  });
  quickBtns.forEach(function(b){ b.disabled = paused; });
}
function setFavOnly(v){
  state.favOnly = v; store.set('favOnly', v);
  if (favBox) favBox.input.checked = v;
  syncClose(); render();
}
function updateCounts(){
  var upcoming = S.filter(function(s){ return !s.past; });
  RINK_LIST.forEach(function(r){
    var n = upcoming.filter(function(s){ return s.rk === r.key && passesOther(s, true) && !schoolHidden(s); }).length;
    countEls[r.key].textContent = '(' + n + ')';
    countEls[r.key].title = n + ' upcoming sessions shown with the current switches';
  });
  var on = RINK_LIST.filter(function(r){ return state.rinks[r.key] !== false; }).length;
  var hidden = upcoming.filter(function(s){ return passesOther(s) && schoolHidden(s); }).length;
  var nFav = keysListedUpcoming(Object.keys(FAVS)).length;
  countEls._favs.textContent = '(' + nFav + ')';
  var bits = [on + ' of ' + RINK_LIST.length + ' rinks'];
  if (D.school) bits.push(state.schoolDuring ? 'school filters on' : 'school filters off');
  if (state.clinics) bits.push('clinics shown');
  $('fsum').textContent = state.shared ? 'showing shared picks' : state.favOnly ? 'favorites only (' + nFav + ')' : bits.join(', ');
  $('hiddenNote').textContent = (state.shared || state.favOnly) ? '' :
    hidden ? hidden + ' upcoming session' + (hidden === 1 ? ' is' : 's are') + ' hidden by the school filters.' : '';
  renderFavBar();
}

// The strip under the filters in Favorites only and shared-link views.
var favBarMode = '';
function goneNote(n, who){
  return n ? n + ' ' + who + ' session' + (n === 1 ? ' is' : 's are') + ' no longer listed; ' + (n === 1 ? 'it' : 'they') + ' may be full or cancelled.' : '';
}
function renderFavBar(){
  var bar = $('favBar'), mode = state.shared ? 'shared' : state.favOnly ? 'favs' : '';
  if (!mode){ bar.hidden = true; bar.textContent = ''; favBarMode = ''; return; }
  bar.hidden = false;
  var keys = mode === 'shared' ? state.shared : Object.keys(FAVS);
  var listed = keysListedUpcoming(keys), gone = keysGone(keys).length;
  var status = bar.querySelector('.status');
  var keepStatus = favBarMode === mode && status ? status.textContent : '';
  favBarMode = mode;
  bar.textContent = '';
  var row = el('div', 'row'), msg = el('div', 'msg');
  if (mode === 'shared'){
    var mine = listed.filter(function(k){ return FAVS[k]; }).length;
    msg.textContent = listed.length
      ? 'Someone shared ' + listed.length + ' session' + (listed.length === 1 ? '' : 's') + ' with you.' + (mine === listed.length ? ' They are all in your favorites already.' : mine ? ' ' + mine + ' already in your favorites.' : '')
      : 'This shared link has no upcoming sessions left.';
    row.append(msg);
    if (listed.length && mine < listed.length){
      var add = el('button', 'btn primary', 'Add these to my favorites'); add.type = 'button';
      add.addEventListener('click', function(){
        listed.forEach(function(k){ FAVS[k] = true; }); saveFavs();
        closeShared(true);
        flash('Added. These are now in your favorites.');
      });
      row.append(add);
    }
    var close = el('button', 'btn', 'Close'); close.type = 'button';
    close.setAttribute('aria-label', 'Close shared picks and show the full calendar');
    close.addEventListener('click', function(){ closeShared(false); });
    row.append(close);
  } else {
    msg.textContent = listed.length
      ? 'Showing your ' + listed.length + ' favorite' + (listed.length === 1 ? '' : 's') + ' only. Other filters are paused.'
      : 'No favorites yet. Tap a session, then tap Add to favorites.';
    row.append(msg);
    if (listed.length){
      var sh = el('button', 'btn primary', 'Share my picks'); sh.type = 'button';
      sh.addEventListener('click', sharePicks);
      row.append(sh);
    }
    var all = el('button', 'btn', 'Show all sessions'); all.type = 'button';
    all.addEventListener('click', function(){ setFavOnly(false); });
    row.append(all);
  }
  bar.append(row);
  if (gone) bar.append(el('div', 'gone', goneNote(gone, mode === 'shared' ? 'shared' : 'starred')));
  var st = el('div', 'status', keepStatus); st.setAttribute('role', 'status'); bar.append(st);
}
function flash(text){ var st = $('favBar').querySelector('.status'); if (st) st.textContent = text; }
function closeShared(toFavs){
  state.shared = null; SHARED = {};
  try { history.replaceState(null, '', location.pathname + location.search); } catch(e){}
  if (toFavs){ state.favOnly = true; store.set('favOnly', true); if (favBox) favBox.input.checked = true; }
  syncClose(); render();
}

// "Share my picks": a link carrying the keys, plus a plain list so the text reads fine on its own.
function sharePicks(){
  var list = keysListedUpcoming(Object.keys(FAVS)).map(function(k){ return BY_KEY[k]; }).sort(byWhen);
  var url = location.origin + location.pathname + '#picks=' + list.map(function(s){ return s.fav; }).join('.');
  var lines = list.slice(0, 8).map(function(s){
    var d = d2(s.date);
    return DAYS[d.getUTCDay()] + ' ' + fmtShort(s.date) + (s.allDay ? '' : ' ' + fmtTime(s.start)) + ': ' + s.title + ', ' + rinkShort(s);
  });
  if (list.length > 8) lines.push('and ' + (list.length - 8) + ' more');
  var text = 'My ice time picks:\n' + lines.join('\n');
  function fallback(){
    var done = function(){ flash('Link copied. Paste it into a text message.'); };
    if (navigator.clipboard && navigator.clipboard.writeText){
      navigator.clipboard.writeText(text + '\n' + url).then(done, showLink);
    } else showLink();
  }
  function showLink(){
    flash('Copy this link and send it:');
    var bar = $('favBar'), old = bar.querySelector('input.link'); if (old) old.remove();
    var inp = el('input', 'link'); inp.type = 'text'; inp.readOnly = true; inp.value = url;
    inp.setAttribute('aria-label', 'Link to your picks'); bar.append(inp); inp.focus(); inp.select();
  }
  if (navigator.share){
    navigator.share({ title: 'Ice time picks', text: text, url: url }).catch(function(e){ if (!e || e.name !== 'AbortError') fallback(); });
  } else fallback();
}
function byWhen(a, b){ var x = a.date + (a.start || ''), y = b.date + (b.start || ''); return x < y ? -1 : x > y ? 1 : 0; }

// ---------- shared bits ----------
function el(tag, cls, text){ var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
function colorize(e, s){ e.style.setProperty('--c', 'var(--' + s.rk + ')'); e.style.setProperty('--cbg', 'var(--' + s.rk + '-bg)'); }
function srExtra(s){
  return el('span', 'sr', ', ' + [fmtLong(s.date), s.allDay ? 'all day' : 'until ' + fmtTimeFull(s.end), s.adult ? 'adult only' : '',
    s.coached ? KIND_LABEL[s.kind] : '', isFav(s) ? 'in your favorites' : '', s.past ? 'already over' : ''].filter(Boolean).join(', '));
}
var STAR_PATH = 'M10 1.6l2.6 5.3 5.8.8-4.2 4.1 1 5.8L10 14.9l-5.2 2.7 1-5.8L1.6 7.7l5.8-.8z';
// Decorative star (its meaning is always spelled out in text next to it or in a screen reader label).
function starIcon(on, cls){
  var ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg'), p = document.createElementNS(ns, 'path');
  svg.setAttribute('viewBox', '0 0 20 20'); svg.setAttribute('class', 'star' + (on ? '' : ' off') + (cls ? ' ' + cls : ''));
  svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('focusable', 'false');
  p.setAttribute('d', STAR_PATH); svg.append(p);
  return svg;
}
// Shared look for blocks and chips: rink color, adult stripes, clinic/camp outline and pill.
function dress(e, s){
  colorize(e, s);
  if (s.adult) e.classList.add('adult');
  if (s.coached) e.classList.add('coached');
  if (s.past) e.classList.add('past');
  if (s.full) e.classList.add('full');
  if (isFav(s)) e.classList.add('fav');
}
function pill(s){ return s.coached ? el('span', 'pill', KIND_LABEL[s.kind]) : null; }
function rinkShort(s){ return RINK[s.rk] ? RINK[s.rk].short : ''; }
function chipFor(s, prefix){
  var c = el('button', 'chip'); c.type = 'button'; dress(c, s);
  if (isFav(s)) c.append(starIcon(true));
  var p = pill(s); if (p) c.append(p);
  c.append(document.createTextNode(prefix + (s.adult ? 'Adult: ' : '') + s.title + ' ' + rinkShort(s)));
  c.append(srExtra(s));
  c.addEventListener('click', function(){ openDetail(s); });
  return c;
}
function sessionsOn(date){ return S.filter(function(s){ return s.date === date && visible(s); }).sort(function(a,b){ return a.start < b.start ? -1 : a.start > b.start ? 1 : 0; }); }

// ---------- week view ----------
function renderWeek(){
  var ws = weekStart(state.anchor), main = $('main');
  main.textContent = '';
  var grid = el('div', 'wk'); grid.style.setProperty('--hours', H1 - H0);
  grid.append(el('div', 'corner'));
  var days = []; for (var i = 0; i < 7; i++) days.push(addDays(ws, i));
  days.forEach(function(day){
    var h = el('div', 'dh'); var d = d2(day);
    h.append(document.createTextNode(DAYS[d.getUTCDay()] + ' ' + MONTHS[d.getUTCMonth()]));
    h.append(el('b', null, String(d.getUTCDate())));
    if (day === TODAY) h.classList.add('is-today');
    if (day < FIRST || day > LAST) { h.classList.add('out'); h.title = 'Outside the dates the scraper covered'; }
    grid.append(h);
  });
  var times = el('div', 'times');
  for (var hr = H0; hr < H1; hr++){
    var sp = el('span', null, fmtTime(String(hr).padStart(2,'0') + ':00'));
    sp.style.top = ((hr - H0) * 100 / (H1 - H0)) + '%';
    times.append(sp);
  }
  var shown = 0;
  // Camps with no posted times get a row of their own under the day names.
  var allDayByDay = days.map(function(day){ return sessionsOn(day).filter(function(s){ return s.allDay; }); });
  if (allDayByDay.some(function(l){ return l.length; })){
    grid.append(el('div', 'adc', 'All day'));
    allDayByDay.forEach(function(list){
      var cell = el('div', 'ad'); shown += list.length;
      list.forEach(function(s){ cell.append(chipFor(s, '')); });
      grid.append(cell);
    });
  }
  grid.append(times);
  days.forEach(function(day){
    var col = el('div', 'col');
    if (day === TODAY) col.classList.add('is-today');
    if (day < FIRST || day > LAST) col.classList.add('out');
    var list = sessionsOn(day).filter(function(s){ return !s.allDay; }); shown += list.length;
    layoutLanes(list).forEach(function(p){
      // The card is a box holding two buttons side by side: the body opens details, the star toggles.
      var s = p.s, w = el('div', 'ev'), b = el('button', 'ev-open');
      w.dataset.fav = s.fav; dress(w, s);
      var top = (mins(s.start) - H0*60) / 60, len = Math.max(20, mins(s.end) - mins(s.start)) / 60;
      w.style.top = 'calc(' + top + ' * var(--hour) + 1px)';
      w.style.height = 'calc(' + len + ' * var(--hour) - 2px)';
      w.style.left = 'calc(' + (p.lane / p.lanes * 100) + '% + 2px)';
      w.style.width = 'calc(' + (100 / p.lanes) + '% - 4px)';
      b.type = 'button';
      var t = el('span', 't'); var pl = pill(s); if (pl) t.append(pl);
      t.append(document.createTextNode((s.adult ? 'Adult: ' : '') + s.title)); b.append(t);
      b.append(el('span', 's', fmtTime(s.start) + ' ' + rinkShort(s)));
      var sl = spotsShort(s); if (sl) b.append(el('span', 's sp', sl));
      b.append(srExtra(s));
      b.addEventListener('click', function(){ openDetail(s); });
      w.append(b, cardStar(s));
      col.append(w);
    });
    if (day === TODAY && NOW_MIN >= H0*60 && NOW_MIN <= H1*60){
      var n = el('div', 'now'); n.style.top = 'calc(' + ((NOW_MIN - H0*60) / 60) + ' * var(--hour))';
      n.setAttribute('aria-hidden', 'true'); col.append(n);
    }
    grid.append(col);
  });
  main.append(grid);
  var ti = days.indexOf(TODAY);
  // Favorites and shared picks: start at the first day that has one (today or later if possible).
  if ((state.shared || state.favOnly) && shown){
    var has = days.map(function(d){ return sessionsOn(d).length > 0; });
    var fi = has.findIndex(function(h, i){ return h && days[i] >= TODAY; });
    ti = fi > -1 ? fi : has.indexOf(true);
  }
  var tc = grid.querySelectorAll('.col')[ti];
  // With nothing to show, stay at the left edge so the centered message is on screen.
  main.scrollLeft = (shown && ti > 0 && tc) ? tc.offsetLeft - grid.querySelector('.times').offsetWidth : 0;
  if (!shown && (state.shared || state.favOnly)){
    // Favorites can be weeks apart, so offer a jump to the next one instead of a dead end.
    var picks = S.filter(function(s){ return visible(s) && !s.past; }).sort(byWhen);
    var next = picks.filter(function(s){ return s.date > days[6]; })[0] || picks.filter(function(s){ return s.date < days[0]; })[0];
    var box = el('div', 'weekmsg', (state.shared ? 'None of the shared picks' : 'None of your favorites') + ' fall in this week.');
    if (next){
      var jb = el('button', 'btn', (next.date > days[6] ? 'Next one: ' : 'Earlier one: ') + DAYS[d2(next.date).getUTCDay()] + ' ' + fmtShort(next.date));
      jb.type = 'button';
      jb.addEventListener('click', function(){ state.anchor = next.date; render(); });
      box.append(jb);
    }
    main.append(box);
  } else if (!shown){
    var any = S.some(function(s){ return s.date >= days[0] && s.date <= days[6]; });
    var msg = (days[6] < FIRST || days[0] > LAST) ? 'No data for this week. The scraper covered ' + fmtShort(FIRST) + ' to ' + fmtShort(LAST) + '.'
      : any ? 'No sessions this week with the current filters.' + (S.some(function(s){ return s.date >= days[0] && s.date <= days[6] && passesOther(s) && schoolHidden(s); }) ? ' Some are hidden by the school filters.' : '')
      : 'Nothing posted for this week yet. The rinks post next month around mid-month; re-run the scraper to pick it up.';
    main.append(el('div', 'weekmsg', msg));
  }
  $('rangeLabel').textContent = fmtShort(days[0]) + ' to ' + fmtShort(days[6]) + ', ' + days[6].slice(0,4);
  $('prevBtn').setAttribute('aria-label', 'Previous week'); $('nextBtn').setAttribute('aria-label', 'Next week');
  $('prevBtn').disabled = addDays(ws, -1) < FIRST;
  $('nextBtn').disabled = addDays(ws, 7) > LAST;
}

// Star toggle on a week card. Redraws the calendar (counts, favorites-only view), keeps the scroll
// position, and puts keyboard focus back on the same star so a keyboard user doesn't lose their place.
function cardStar(s){
  var on = isFav(s), fb = el('button', 'evstar'); fb.type = 'button';
  fb.setAttribute('aria-pressed', String(on));
  fb.setAttribute('aria-label', 'Add ' + (s.adult ? 'Adult: ' : '') + s.title + ' at ' + rinkShort(s) + ' on ' + fmtLong(s.date) + ', ' +
    fmtTimeFull(s.start) + ' to favorites');
  fb.append(starIcon(on));
  fb.addEventListener('click', function(e){
    e.stopPropagation();
    toggleFav(s);
    var m = $('main'), top = m.scrollTop, left = m.scrollLeft;
    render(); m.scrollTop = top; m.scrollLeft = left;
    var again = m.querySelector('.ev[data-fav="' + s.fav + '"] .evstar');
    (again || m).focus({ preventScroll: true });
    toast(isFav(s), isFav(s) ? 'Added to favorites' : 'Removed from favorites');
  });
  return fb;
}
var toastTimer = 0;
function toast(on, text){
  var t = $('toast'); t.textContent = ''; t.classList.remove('on');
  t.append(starIcon(on), el('span', null, text));
  void t.offsetWidth; t.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(function(){ t.classList.remove('on'); }, 1800);
}

// Side-by-side columns for sessions that overlap in time on the same day.
function layoutLanes(list){
  var out = [], cluster = [], clusterEnd = -1, laneEnds = [];
  function flush(){ var n = laneEnds.length; cluster.forEach(function(p){ p.lanes = n; out.push(p); }); cluster = []; laneEnds = []; }
  list.forEach(function(s){
    var a = mins(s.start), b = mins(s.end);
    if (cluster.length && a >= clusterEnd) flush();
    var lane = laneEnds.findIndex(function(e){ return e <= a; });
    if (lane < 0) { lane = laneEnds.length; laneEnds.push(b); } else laneEnds[lane] = b;
    cluster.push({ s: s, lane: lane });
    clusterEnd = Math.max(cluster.length === 1 ? b : clusterEnd, b);
  });
  flush();
  return out;
}

// ---------- month view ----------
function renderMonth(){
  var ms = monthStart(state.anchor), main = $('main'), m = d2(ms).getUTCMonth();
  main.textContent = '';
  var grid = el('div', 'mo');
  DAYS.forEach(function(d){ grid.append(el('div', 'wd', d)); });
  var day = weekStart(ms), end = addDays(weekStart(addDays(addMonths(ms, 1), -1)), 6);
  for (; day <= end; day = addDays(day, 1)){
    (function(day){
      var cell = el('div', 'cell'), list = sessionsOn(day);
      if (d2(day).getUTCMonth() !== m) cell.classList.add('other');
      if (day < FIRST || day > LAST) cell.classList.add('out');
      if (day === TODAY) cell.classList.add('is-today');
      var dn = el('button', 'dnum'); dn.type = 'button';
      dn.append(el('span', null, String(d2(day).getUTCDate())));
      var dots = el('span', 'dots');
      list.forEach(function(s){ var i = el('i', s.adult ? 'adult' : s.coached ? 'coached' : ''); if (isFav(s)) i.classList.add('fav'); colorize(i, s); dots.append(i); });
      var nf = list.filter(isFav).length;
      dn.append(dots);
      dn.append(el('span', 'sr', ' ' + fmtLong(day) + ', ' + list.length + ' session' + (list.length === 1 ? '' : 's') +
        (nf ? ', ' + nf + ' in your favorites' : '') + ', open this week'));
      dn.addEventListener('click', function(){ state.anchor = day; setView('week'); });
      cell.append(dn);
      var MAX = 4;
      list.slice(0, MAX).forEach(function(s){ cell.append(chipFor(s, s.allDay ? '' : fmtTime(s.start) + ' ')); });
      if (list.length > MAX){
        var mo = el('button', 'more', '+' + (list.length - MAX) + ' more'); mo.type = 'button';
        mo.addEventListener('click', function(){ state.anchor = day; setView('week'); });
        cell.append(mo);
      }
      grid.append(cell);
    })(day);
  }
  main.append(grid);
  $('rangeLabel').textContent = MONTHS_LONG[m] + ' ' + ms.slice(0,4);
  $('prevBtn').setAttribute('aria-label', 'Previous month'); $('nextBtn').setAttribute('aria-label', 'Next month');
  $('prevBtn').disabled = addDays(ms, -1) < FIRST;
  $('nextBtn').disabled = addMonths(ms, 1) > LAST;
}

// ---------- detail ----------
// Why a session is "too close to school", with the actual clock times.
function hm(n){ return String(Math.floor(n/60)).padStart(2,'0') + ':' + String(n%60).padStart(2,'0'); }
function closeText(s){
  var r = schoolTimes(s, D.school), tr = D.school.travel, where = rinkShort(s) || s.rink;
  if (!r) return '';
  if (r.back !== null) return 'Too close to school. After ' + tr.gearOffMinutes + ' minutes to get gear off, the ' + r.drive + '-minute drive home from ' + where +
    ', a ' + tr.showerMinutes + '-minute shower and ' + tr.homeToSchoolMinutes + ' minutes to school, the earliest they reach school is ' + fmtTimeFull(hm(r.back)) +
    ', after the ' + fmtTimeFull(hm(r.bell)) + ' bell.';
  return 'Too close to school. Leaving at ' + fmtTimeFull(hm(r.release)) + ', the ' + r.drive + '-minute drive to ' + where + ' and ' + tr.gearOnMinutes +
    ' minutes to get gear on puts them on the ice at ' + fmtTimeFull(hm(r.ready)) + ', after the ' + fmtTimeFull(s.start) + ' start.';
}
function openDetail(s){
  var dlg = $('dlg'); dlg.textContent = ''; colorize(dlg, s);
  var head = el('div', 'd-head' + (s.adult ? ' adult' : ''));
  head.append(el('div', 'd-rink', s.rink));
  var h2 = el('h2', 'd-title'); h2.id = 'dTitle';
  var tstar = starIcon(true); tstar.style.display = isFav(s) ? '' : 'none';
  h2.append(tstar, el('span', null, s.title)); head.append(h2);
  head.append(el('div', 'd-when', fmtLong(s.date) + ', ' + (s.allDay ? 'daily times are on the camp page' : fmtTimeFull(s.start) + ' to ' + fmtTimeFull(s.end))));
  if (s.coached) head.append(el('span', 'd-kind', KIND_LABEL[s.kind]));
  var x = el('button', 'd-close', '\u00d7'); x.type = 'button'; x.setAttribute('aria-label', 'Close');
  x.addEventListener('click', function(){ dlg.close(); });
  head.append(x);
  var body = el('div', 'd-body');

  if (s.past) body.append(el('div', 'warn', 'This session has already happened.'));
  if (s.adult) body.append(el('div', 'warn', 'Not open to a ' + D.kidAge + '-year-old. Shown for reference.'));
  if (s.school === 'during') body.append(el('div', 'warn school', s.allDay ? 'This camp day is a school day.' : 'This is during school hours.'));
  if (s.school === 'close') body.append(el('div', 'warn school', closeText(s)));
  if (s.noOnline){
    var co = el('div', 'callout');
    co.append(el('div', null, 'Online sign-up is off for this session.'));
    if (s.phone){
      var line = el('div'); line.append(document.createTextNode('Call '));
      var a = el('a', null, s.phone); a.href = 'tel:' + s.phone.replace(/-/g, ''); line.append(a);
      line.append(document.createTextNode(' or pay at the front desk.')); co.append(line);
    }
    body.append(co);
  }
  var dl = el('dl');
  function row(k, v, cls){ if (!v) return; dl.append(el('dt', null, k)); var dd = el('dd', cls, v); dl.append(dd); }
  row('Session', s.type + (s.program && s.program.toLowerCase() !== s.type.toLowerCase() ? ' (' + s.program + ')' : ''));
  row('Ages', s.ages);
  row('Price', s.price);
  row(s.kind === 'camp' ? 'Camp dates' : 'Package', s.series);
  row('Spots left', s.spots ? (s.full ? s.spots + ' (full)' : s.spots) : '', s.full ? 'full' : '');
  body.append(dl);
  var notes = s.notes.split(/\.\s+/).map(function(n){ return n.replace(/\.$/, '').trim(); })
    .filter(function(n){ return n && !/no online sign-up/i.test(n); });
  if (notes.length){ var ul = el('ul', 'notes'); notes.forEach(function(n){ ul.append(el('li', null, n)); }); body.append(ul); }

  if (s.url){
    var book = el('a', 'book' + (s.noOnline ? ' alt' : ''));
    book.href = s.url; book.target = '_blank'; book.rel = 'noopener noreferrer';
    book.textContent = s.noOnline ? 'Open the rink calendar' : /session page/i.test(s.urlLabel) ? 'Open the session page'
      : /camp's page|clinic page/i.test(s.urlLabel) ? 'Open the ' + (s.kind === 'camp' ? 'camp' : 'clinic') + ' page' : 'Book this session';
    body.append(book);
  }
  // Star toggle: one tap on or off, saved on this phone only.
  var fb = el('button', 'favbtn'); fb.type = 'button';
  function syncFavBtn(){
    var on = isFav(s);
    fb.textContent = '';
    fb.append(starIcon(on), el('span', null, on ? 'Remove from favorites' : 'Add to favorites'));
    fb.setAttribute('aria-pressed', String(on));
    tstar.style.display = on ? '' : 'none';
  }
  fb.addEventListener('click', function(){
    toggleFav(s); syncFavBtn();
    var keep = $('main').scrollTop; render(); $('main').scrollTop = keep;
  });
  syncFavBtn();
  body.append(fb);
  var adds = el('div', 'adds');
  var ics = el('button', 'btn', 'Add to my calendar (.ics)'); ics.type = 'button';
  ics.addEventListener('click', function(){ downloadIcs(s); });
  var g = el('a', 'btn', 'Add to Google Calendar'); g.href = googleLink(s); g.target = '_blank'; g.rel = 'noopener noreferrer';
  adds.append(ics, g); body.append(adds);
  body.append(el('p', 'fine', 'Spots and prices as of the last data pull. The booking page has the live numbers.'));

  dlg.append(head, body);
  dlg.showModal();
  x.focus();
}
$('dlg').addEventListener('click', function(e){ if (e.target === this) this.close(); });

// ---------- calendar files ----------
function stamp(date, hhmm){ return date.replace(/-/g, '') + 'T' + hhmm.replace(':', '') + '00'; }
function icsEsc(t){ return String(t).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n'); }
function fold(line){
  // Calendar files cap lines at 75 bytes; longer lines continue on the next line after a space.
  var enc = new TextEncoder(), out = [], cur = '', size = 0;
  for (var ch of line){
    var n = enc.encode(ch).length;
    if (size + n > (out.length ? 74 : 75)){ out.push(cur); cur = ''; size = 0; }
    cur += ch; size += n;
  }
  out.push(cur);
  return out.join('\r\n ');
}
function describe(s){
  return [s.rink, s.type, 'Ages: ' + s.ages, 'Price: ' + s.price, s.series ? (s.kind === 'camp' ? 'Camp dates: ' : 'Package: ') + s.series : '',
    'Spots left when pulled: ' + s.spots, s.notes, s.url ? 'Book or check: ' + s.url : ''].filter(Boolean).join('\n');
}
function summary(s){ return s.title + ', ' + (RINK[s.rk] ? RINK[s.rk].short : s.rink); }
function place(s){ return RINK[s.rk] ? RINK[s.rk].place : s.rink; }
function downloadIcs(s){
  var dtstamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  var lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//iceTimeOpportunities//Stick time calendar//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    'BEGIN:VTIMEZONE', 'TZID:America/Phoenix', 'BEGIN:STANDARD', 'DTSTART:19700101T000000', 'TZOFFSETFROM:-0700', 'TZOFFSETTO:-0700',
    'TZNAME:MST', 'END:STANDARD', 'END:VTIMEZONE',
    'BEGIN:VEVENT',
    'UID:' + s.id + '@sticktime.local',
    'DTSTAMP:' + dtstamp,
    s.allDay ? 'DTSTART;VALUE=DATE:' + s.date.replace(/-/g, '') : 'DTSTART;TZID=America/Phoenix:' + stamp(s.date, s.start),
    s.allDay ? 'DTEND;VALUE=DATE:' + addDays(s.date, 1).replace(/-/g, '') : 'DTEND;TZID=America/Phoenix:' + stamp(s.date, s.end),
    'SUMMARY:' + icsEsc(summary(s)),
    'LOCATION:' + icsEsc(place(s)),
    'DESCRIPTION:' + icsEsc(describe(s))
  ];
  if (s.url) lines.push('URL:' + s.url);
  lines.push('END:VEVENT', 'END:VCALENDAR');
  var text = lines.map(fold).join('\r\n') + '\r\n';
  var blob = new Blob([text], { type: 'text/calendar;charset=utf-8' });
  var a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = ('sticktime-' + s.date + '-' + (s.allDay ? 'allday' : s.start.replace(':', '')) + '-' + s.rk + '.ics');
  document.body.append(a); a.click(); a.remove();
  setTimeout(function(){ URL.revokeObjectURL(a.href); }, 4000);
}
function googleLink(s){
  var p = new URLSearchParams({ action: 'TEMPLATE', text: summary(s), dates: s.allDay ? s.date.replace(/-/g, '') + '/' + addDays(s.date, 1).replace(/-/g, '') : stamp(s.date, s.start) + '/' + stamp(s.date, s.end),
    ctz: 'America/Phoenix', location: place(s), details: describe(s) });
  return 'https://calendar.google.com/calendar/render?' + p.toString();
}

// ---------- footer ----------
function buildFooter(){
  var f = $('foot'); f.textContent = '';
  var g = D.generatedAt || '', gd = g.slice(0,10), gt = g.slice(11,16);
  var age = gd ? Math.round((d2(TODAY) - d2(gd)) / 864e5) : 0;
  var txt = el('span', age > STALE_DAYS ? 'stale' : null,
    'Data pulled ' + (gd ? fmtShort(gd) + ', ' + gd.slice(0,4) + ' at ' + fmtTimeFull(gt) + ' Arizona time' : 'unknown') +
    (age > STALE_DAYS ? ' (' + age + ' days ago)' : '') + '. ');
  f.append(txt);
  f.append(document.createTextNode('Covers ' + fmtShort(FIRST) + ' to ' + fmtShort(LAST) + '. Ages checked for a ' + D.kidAge + '-year-old. '));
  if (D.school){
    var sd = el('details'); sd.append(el('summary', null, 'How the school filters work'));
    var su = el('ul'), sc = D.school, wd = sc.normalDays.weekdays;
    su.append(el('li', null, 'School days: ' + wd[0] + ' to ' + wd[wd.length-1] + ', ' + fmtTimeFull(sc.normalDays.start) + ' to ' + fmtTimeFull(sc.normalDays.end) + '.'));
    var tr = sc.travel;
    su.append(el('li', null, 'Morning sessions: the session has to end early enough for ' + tr.gearOffMinutes + ' minutes to get gear off, the drive home, a ' +
      tr.showerMinutes + '-minute shower and ' + tr.homeToSchoolMinutes + ' minutes to school, all before the ' + fmtTimeFull(sc.normalDays.start) + ' bell. There is no limit on how early it starts.'));
    su.append(el('li', null, 'Afternoon sessions: from ' + fmtTimeFull(sc.normalDays.end) + ', the drive to the rink plus ' + tr.gearOnMinutes +
      ' minutes to get gear on has to fit before the session starts. "Too close to school" hides sessions that don\'t fit.'));
    var dl = Object.keys(tr.driveMinutes).sort(function(a, b){ return tr.driveMinutes[a] - tr.driveMinutes[b]; })
      .map(function(k){ var r = D.rinks.filter(function(x){ return x.name === k || k.indexOf(x.short) > -1; })[0]; return (r ? r.short : k) + ' ' + tr.driveMinutes[k]; });
    su.append(el('li', null, 'Drive time per rink, in minutes (Google Maps, typical school-day morning and after-school traffic, top of the range): ' + dl.join(', ') + '.'));
    su.append(el('li', null, 'Adult-only sessions are never hidden by these filters.'));
    sc.shortDays.forEach(function(x){ su.append(el('li', null, fmtShort(x.date) + ': ' + x.label + ', school ' + fmtTimeFull(x.start) + ' to ' + fmtTimeFull(x.end) + '.')); });
    sc.noSchool.forEach(function(x){ su.append(el('li', null, x.label + ': ' + fmtShort(x.from) + (x.to !== x.from ? ' to ' + fmtShort(x.to) : '') + ', nothing hidden.')); });
    su.append(el('li', null, 'Weekends are never hidden.'));
    sd.append(su); f.append(sd); f.append(document.createTextNode(' '));
  }
  if (D.gaps && D.gaps.length){
    var det = el('details'); det.append(el('summary', null, 'What this data misses'));
    var ul = el('ul'); D.gaps.forEach(function(x){ ul.append(el('li', null, x)); }); det.append(ul); f.append(det);
  }
}

// ---------- wiring ----------
function setView(v){
  state.view = v; store.set('view', v);
  $('weekBtn').setAttribute('aria-pressed', v === 'week'); $('monthBtn').setAttribute('aria-pressed', v === 'month');
  render();
}
function render(){
  if (state.view === 'month') renderMonth(); else renderWeek();
  updateCounts();
}
function step(n){
  if (state.view === 'month'){
    var t = addMonths(state.anchor, n);
    state.anchor = t < FIRST ? FIRST : t;
  } else state.anchor = addDays(state.anchor, 7*n);
  render();
}
$('prevBtn').addEventListener('click', function(){ if (!this.disabled) step(-1); });
$('nextBtn').addEventListener('click', function(){ if (!this.disabled) step(1); });
$('todayBtn').addEventListener('click', function(){ state.anchor = TODAY < FIRST ? FIRST : TODAY > LAST ? LAST : TODAY; render(); });
$('weekBtn').addEventListener('click', function(){ setView('week'); });
$('monthBtn').addEventListener('click', function(){ setView('month'); });
document.addEventListener('keydown', function(e){
  if ($('dlg').open || e.target.closest('input,textarea')) return;
  if (e.key === 'ArrowLeft' && !$('prevBtn').disabled) step(-1);
  if (e.key === 'ArrowRight' && !$('nextBtn').disabled) step(1);
});

// The published copy refreshes twice a week, so anything older than STALE_DAYS means the refresh stopped.
var pulled = (D.generatedAt || '').slice(0,10);
var staleAge = pulled ? Math.round((d2(TODAY) - d2(pulled)) / 864e5) : 0;
if (TODAY > LAST){
  var b = $('banner'); b.hidden = false;
  b.textContent = 'This calendar only runs through ' + fmtShort(LAST) + '. Newer sessions show up after the next refresh.';
} else if (staleAge > STALE_DAYS){
  var b2 = $('banner'); b2.hidden = false;
  b2.textContent = 'This schedule was last updated ' + staleAge + ' days ago. Times and spots may have changed, so check with the rink before you go.';
}
// Rinks that refused this refresh: their sessions are from the last good read. Same 5-day rule, per rink.
if (D.carried && D.carried.length){
  var cn = $('carryNote'); cn.hidden = false;
  D.carried.forEach(function(c){
    var line;
    if (!c.asOf) line = c.who + ": couldn't refresh, so its sessions are missing for now.";
    else {
      var cAge = Math.round((d2(TODAY) - d2(c.asOf)) / 864e5);
      line = c.who + ": couldn't refresh, showing schedule from " + fmtShort(c.asOf) + '.' +
        (cAge > STALE_DAYS ? ' That is ' + cAge + ' days old, so check with the rink before you go.' : '');
    }
    cn.append(el('p', null, line));
  });
}
// Opened from a shared link: jump to the week of the first upcoming pick.
function startShared(){
  SHARED = sharedSet();
  var first = keysListedUpcoming(state.shared).map(function(k){ return BY_KEY[k]; }).sort(byWhen)[0];
  if (first){ state.anchor = first.date; if (state.view === 'month') state.view = 'week'; }
}
if (state.shared) startShared();
window.addEventListener('hashchange', function(){
  var m = location.hash.match(/(?:^#|&)picks=([a-z0-9.]*)/);
  if (!m) return;
  state.shared = cleanKeys(m[1].split('.')).filter(function(k){ return keyDate(k) >= TODAY; });
  startShared(); syncClose(); setView(state.view);
});
buildFilters();
buildFooter();
setView(state.view);
})();
</script>
</body>
</html>
`;

// Standalone run (after TEMPLATE is defined).
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const dataDir = path.join(here, '..', 'data');
  const csv =
    process.argv[2] ||
    fs
      .readdirSync(dataDir)
      .filter((f) => /^sticktime-\d{4}-\d{2}-\d{2}\.csv$/.test(f))
      .sort()
      .map((f) => path.join(dataDir, f))
      .pop();
  if (!csv) {
    console.error('No data/sticktime-YYYY-MM-DD.csv found. Run node scraper/run.mjs first.');
    process.exit(1);
  }
  const sessions = sessionsFromCsv(csv);
  const dates = sessions.map((s) => s.date).sort();
  // Pull time = when the CSV was written, in Arizona time (UTC-7 all year).
  const generatedAt = new Date(fs.statSync(csv).mtimeMs - 7 * 3600 * 1000).toISOString().slice(0, 19);
  const start = path.basename(csv).match(/(\d{4}-\d{2}-\d{2})/)[1];
  // Same default window as run.mjs (start plus 33 days), stretched if the CSV runs longer.
  const end = [addDays(start, 33), dates[dates.length - 1] || start].sort().pop();
  const school = loadSchoolCalendar(path.join(here, 'school-calendar.json'));
  const file = writeCalendar(path.dirname(csv), { sessions, generatedAt, start, end, school });
  console.error(`Wrote ${file} (${sessions.length} sessions from ${path.basename(csv)})`);
}
