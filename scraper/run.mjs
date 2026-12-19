#!/usr/bin/env node
// Builds the consolidated stick time table for the Phoenix-area rinks.
//
//   node scraper/run.mjs                       (today through 33 days out)
//   node scraper/run.mjs --start 2026-12-01 --end 2027-01-03
//   node scraper/run.mjs --kid-age 13 --print-days 14
//   node scraper/run.mjs --previous data/previous.json   (last published sessions.json)
//
// Writes data/sticktime-<start>.md, data/sticktime-<start>.csv, the calendar page and
// data/sessions.json (the raw sessions per source, read back next run; see carry.mjs).
// Read only: no logins, no bookings, one request per second.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { arizonaNow, addDays, sortSessions, toCsv, toMarkdownTable, loadSchoolCalendar } from './lib.mjs';
import { scrapeDaySmart } from './sources/daysmart.mjs';
import { scrapeSportified } from './sources/sportified.mjs';
import { scrapeIceDen } from './sources/iceden.mjs';
import { scrapeCcic } from './sources/ccic.mjs';
import { writeCalendar, schoolConflict } from './calendar.mjs';
import { SNAPSHOT_FILE, readSnapshot, mergeSnapshots, stillAhead, writeSnapshot } from './carry.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const nowLocal = arizonaNow();
const today = nowLocal.slice(0, 10);
const start = arg('start', today);
const end = arg('end', addDays(start, 33));
const kidAge = Number(arg('kid-age', 13));
const printDays = Number(arg('print-days', 0));
const outDir = path.resolve(arg('out', path.join(here, '..', 'data')));
const log = (m) => console.error(m);

log(`Window ${start} to ${end} (Arizona time now ${nowLocal}), eligibility for age ${kidAge}`);

// School hours for the page's school filters. A broken file stops the run (and so the publish)
// rather than silently showing sessions the boys can't make.
const school = loadSchoolCalendar(path.join(here, 'school-calendar.json'));

// The last good sessions per source, for any rink that can't be read this time. Newest read wins
// across: the file named by --previous (the cloud refresh downloads the published one), the
// sessions.json left in the output folder by the last local run, and a committed seed.
const previous = mergeSnapshots(
  [arg('previous', null), path.join(outDir, SNAPSHOT_FILE), path.join(here, 'seed-sessions.json')].map((f) => readSnapshot(f, log)),
);

const fmtDay = (iso) => `${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(iso.slice(5, 7)) - 1]} ${Number(iso.slice(8, 10))}`;

// id: the key in sessions.json. Never rename one, or the next run can't find that source's last good read.
const SOURCES = [
  ['azice', 'AZ Ice Gilbert, Arcadia and Peoria', 'DaySmart', scrapeDaySmart],
  ['tempe', 'Mountain America Community Iceplex (Tempe)', 'Sportified', scrapeSportified],
  ['iceden', 'Ice Den Chandler and Ice Den Scottsdale', 'SportsEngine', scrapeIceDen],
  ['mesa', 'Coyotes Community Ice Center (Mesa)', 'clinic pages', scrapeCcic],
];

const results = [];
const failed = [];
const snapshot = {}; // what goes into this run's sessions.json
const carried = []; // per failed source, for the note at the top of the page
// No single rink stops the publish. A rink that fails keeps its last good sessions (marked as
// such on the page); only a run where every rink fails is treated as an outage.
for (const [id, who, via, fn] of SOURCES) {
  const label = `${who} (${via})`;
  log(`Reading ${label}...`);
  try {
    const r = await fn({ start, end, today, nowLocal, kidAge, log });
    snapshot[id] = { asOf: today, sessions: structuredClone(r.sessions) };
    results.push({ label, ...r });
  } catch (err) {
    failed.push(who);
    const prev = previous[id];
    const keep = prev ? stillAhead(prev.sessions, nowLocal) : [];
    if (prev) snapshot[id] = { asOf: prev.asOf, sessions: structuredClone(keep) };
    carried.push({ who, asOf: prev ? prev.asOf : '', count: keep.length });
    const from = prev ? fmtDay(prev.asOf) : '';
    log(`  FAILED: ${err.message}. ${prev ? `Reusing ${keep.length} sessions read ${prev.asOf}.` : 'No earlier read to fall back on.'}`);
    const flag = `Schedule from ${from}: this rink could not be refreshed, so check with the rink before you go`;
    results.push({
      label,
      sessions: keep.map((s) => ({ ...s, notes: s.notes ? `${flag}. ${s.notes}` : flag })),
      gaps: [
        prev
          ? `${who}: could not be read this time (${err.message}). Showing the ${keep.length} upcoming sessions from the ${from} read; times and spots may have changed.`
          : `${who}: could not be read this time (${err.message}). Its sessions are missing until the next refresh.`,
      ],
    });
  }
}

const all = sortSessions(results.flatMap((r) => r.sessions));
const gaps = results.flatMap((r) => r.gaps);

const tag = { open: 'YES', unclear: 'UNCLEAR', 'not-open': 'NO' };
const KIND = { open: 'Open ice', clinic: 'Clinic', camp: 'Camp' };
for (const s of all) {
  s.kind = s.kind || 'open';
  s.ages = `${tag[s.eligibility]}: ${s.ages}`;
  s.kindLabel = KIND[s.kind];
}

// The markdown and CSV keep the open-ice table as before; clinics and camps get their own section.
const main = all.filter((s) => s.eligibility !== 'not-open' && s.kind === 'open');
const clinics = all.filter((s) => s.eligibility !== 'not-open' && s.kind !== 'open');
const notOpen = all.filter((s) => s.eligibility === 'not-open');
const makeable = main.filter((s) => !schoolConflict(s, school, { during: true, close: true }));

// ---------- markdown ----------
const counts = (rows) =>
  Object.entries(rows.reduce((m, s) => ((m[s.rink] = (m[s.rink] || 0) + 1), m), {}))
    .map(([k, v]) => `${k}: ${v}`)
    .join(' · ');

const appendixRows = (() => {
  // Collapse the appendix to one line per rink and program, so the reader sees what exists without
  // scrolling through every adult session.
  const groups = new Map();
  for (const s of notOpen) {
    const key = `${s.rink}|${s.type}|${s.programName}`;
    if (!groups.has(key)) groups.set(key, { ...s, dates: [] });
    groups.get(key).dates.push(`${s.date.slice(5)} ${s.time}`);
  }
  return [...groups.values()];
})();

const md = [];
md.push(`# Stick time and open hockey: ${start} to ${end}`);
md.push('');
md.push(`Generated ${nowLocal.replace('T', ' ')} Arizona time by \`node scraper/run.mjs\`. Eligibility checked for a ${kidAge}-year-old.`);
md.push('');
md.push(`**Open-ice sessions open to a ${kidAge}-year-old (or unclear):** ${main.length} (${counts(main) || 'none'})`);
md.push('');
md.push(`**Of those, ones the boys can make around school** (each rink's drive plus gear and shower time, from scraper/school-calendar.json): ${makeable.length} (${counts(makeable) || 'none'})`);
md.push('');
md.push('"Ages" starts with YES (open to the boys) or UNCLEAR (check with the rink). Times are Arizona local. "Spots left" comes from the booking system at the time of the run; "Not shown" means the rink does not publish a cap for that session.');
md.push('');
md.push(toMarkdownTable(main));
md.push('');
md.push('## Clinics and camps');
md.push('');
md.push('Coached sessions the boys are eligible for (or where eligibility is unclear). On the calendar page they sit behind the "Show clinics and camps" switch. Learn to skate, figure skating, adult and goalie-only sessions are left out.');
md.push('');
md.push(clinics.length ? toMarkdownTable(clinics) : 'None found in this window.');
md.push('');
md.push(`## Appendix: sessions NOT open to a ${kidAge}-year-old`);
md.push('');
if (!appendixRows.length) md.push('None found in this window.');
else {
  md.push('| Rink | Session | Ages rule | Price | Dates in window |');
  md.push('|---|---|---|---|---|');
  for (const g of appendixRows) {
    md.push(`| ${g.rink} | ${g.programName} | ${g.ages.replace(/^NO: /, '')} | ${g.price} | ${g.dates.length} session${g.dates.length === 1 ? "" : "s"}: ${g.dates.join(', ')} |`);
  }
}
md.push('');
md.push('## Coverage notes');
md.push('');
for (const g of gaps) md.push(`- ${g}`);
md.push('- AZ Ice Gilbert, Arcadia and Peoria: read from the DaySmart booking system that powers apps.daysmartrecreation.com (company "azice"). Reliable: it is the same data the booking page shows.');
md.push('- AZ Ice Gilbert "Book (drop-in page)" links open that day\'s drop-in list for Gilbert; pick the session and "Add to cart" (needs a DaySmart account, free to create).');
md.push('- AZ Ice Arcadia stick time has online sign-up switched off in DaySmart, so it never appears on the online drop-in page. Rows link to the public DaySmart calendar for that day (it lists every AZ Ice rink; look for "AZ Ice Arcadia"). Call 602-957-9966 to confirm how to pay, most likely at the front desk.');
md.push('- Gilbert "Spots left" counts single-session sign-ups. DaySmart also shows about 19 people signed up for the whole month of Gilbert stick time; it is not confirmed whether they count against the 30 spots, so popular sessions may be busier than the number suggests.');
md.push('- Mountain America Community Iceplex: read from mullett.sportified.net program pages. The full schedule page there is behind a bot check, so only the next handful of sessions per program are visible.');
md.push('- Ice Den Chandler and Ice Den Scottsdale: youth stick time and youth clinics are read from their public SportsEngine sign-up pages; camps from each rink camps page. Youth stick time there is coached (drills, then scrimmage), sold in seasonal batches, and needs the Coyotes Development Program Initiation program finished. Adult sessions there are 18 and over and are not read.');
md.push('- Coyotes Community Ice Center (Mesa): no stick time program; its clinics are read from hand-typed pages, best effort.');
md.push('- Excluded on purpose: learn to skate and its hockey levels, leagues, tournaments, public skate, freestyle, figure skating, Coaches Corner (private lessons) and goalie-only sessions (the shooter slot at Gilbert is included).');
md.push('');

fs.mkdirSync(outDir, { recursive: true });
const mdPath = path.join(outDir, `sticktime-${start}.md`);
const csvPath = path.join(outDir, `sticktime-${start}.csv`);
fs.writeFileSync(mdPath, md.join('\n'), 'utf8');
fs.writeFileSync(csvPath, toCsv([...main, ...clinics, ...notOpen]), 'utf8');
log(`Wrote ${mdPath}`);
log(`Wrote ${csvPath}`);
log(`Wrote ${writeCalendar(outDir, { sessions: [...main, ...clinics, ...notOpen], generatedAt: nowLocal, start, end, kidAge, gaps, school, carried })}`);
log(`Wrote ${writeSnapshot(path.join(outDir, SNAPSHOT_FILE), { generatedAt: nowLocal, sources: snapshot })}`);
log(`${main.length} open-ice sessions open/unclear (${makeable.length} they can make around school), ${clinics.length} clinic/camp sessions, ${notOpen.length} not open (appendix).`);

if (printDays > 0) {
  const cutoff = addDays(today, printDays - 1);
  const soon = main.filter((s) => s.date <= cutoff);
  console.log(`\nNext ${printDays} days (${today} to ${cutoff}): ${soon.length} sessions\n`);
  console.log(toMarkdownTable(soon));
}

// Exit non-zero only for a real outage: every rink failed, or nothing came back at all. The cloud
// refresh (.github/workflows/refresh.yml) then keeps the last good page live and GitHub emails John.
// A single failed rink publishes, with its last good sessions and a note on the page.
if (failed.length) log(`Could not refresh: ${failed.join(', ')}. Published with their last good sessions where there were any.`);
if (failed.length === SOURCES.length || all.length === 0) {
  log(`NOT OK: ${failed.length === SOURCES.length ? 'every rink failed' : 'no sessions found at all'}`);
  process.exitCode = 1;
}
