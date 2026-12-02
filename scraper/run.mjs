#!/usr/bin/env node
// Builds the consolidated stick time table for the Phoenix-area rinks.
//
//   node scraper/run.mjs                       (today through 33 days out)
//   node scraper/run.mjs --start 2026-12-01 --end 2027-01-03
//   node scraper/run.mjs --kid-age 13 --print-days 14
//
// Writes data/sticktime-<start>.md and data/sticktime-<start>.csv next to this folder.
// Read only: no logins, no bookings, one request per second.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { arizonaNow, addDays, sortSessions, toCsv, toMarkdownTable, COLUMNS } from './lib.mjs';
import { scrapeDaySmart } from './sources/daysmart.mjs';
import { scrapeSportified } from './sources/sportified.mjs';
import { writeCalendar } from './calendar.mjs';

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

const results = [];
const failed = [];
for (const [label, fn] of [
  ['AZ Ice (DaySmart)', scrapeDaySmart],
  ['Mountain America Community Iceplex (Sportified)', scrapeSportified],
]) {
  log(`Reading ${label}...`);
  try {
    results.push({ label, ...(await fn({ start, end, today, nowLocal, kidAge, log })) });
  } catch (err) {
    log(`  FAILED: ${err.message}`);
    failed.push(label);
    results.push({ label, sessions: [], gaps: [`${label}: scrape failed (${err.message}). Re-run, or check the site by hand.`] });
  }
}

const all = sortSessions(results.flatMap((r) => r.sessions));
const gaps = results.flatMap((r) => r.gaps);

const tag = { open: 'YES', unclear: 'UNCLEAR', 'not-open': 'NO' };
for (const s of all) s.ages = `${tag[s.eligibility]}: ${s.ages}`;

const main = all.filter((s) => s.eligibility !== 'not-open');
const notOpen = all.filter((s) => s.eligibility === 'not-open');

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
md.push(`**Sessions open to a ${kidAge}-year-old (or unclear):** ${main.length} (${counts(main) || 'none'})`);
md.push('');
md.push('"Ages" starts with YES (open to the boys) or UNCLEAR (check with the rink). Times are Arizona local. "Spots left" comes from the booking system at the time of the run; "Not shown" means the rink does not publish a cap for that session.');
md.push('');
md.push(toMarkdownTable(main));
md.push('');
md.push('## Appendix: sessions NOT open to a 13-year-old');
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
md.push('- AZ Ice Gilbert and Arcadia: read from the DaySmart booking system that powers apps.daysmartrecreation.com (company "azice"). Reliable: it is the same data the booking page shows.');
md.push('- AZ Ice Gilbert "Book (drop-in page)" links open that day\'s drop-in list for Gilbert; pick the session and "Add to cart" (needs a DaySmart account, free to create).');
md.push('- AZ Ice Arcadia stick time has online sign-up switched off in DaySmart, so it never appears on the online drop-in page. Rows link to the public DaySmart calendar for that day (it lists every AZ Ice rink; look for "AZ Ice Arcadia"). Call 602-957-9966 to confirm how to pay, most likely at the front desk.');
md.push('- Gilbert "Spots left" counts single-session sign-ups. DaySmart also shows about 19 people signed up for the whole month of Gilbert stick time; it is not confirmed whether they count against the 30 spots, so popular sessions may be busier than the number suggests.');
md.push('- Mountain America Community Iceplex: read from mullett.sportified.net program pages. The full schedule page there is behind a bot check, so only the next handful of sessions per program are visible.');
md.push('- Excluded on purpose: classes, clinics, camps, learn to skate, leagues, public skate, freestyle, Coaches Corner, power skating, and the goalie-only skills clinic at Gilbert (its shooter slot is included). Chandler Ice Den is not scraped (no youth stick time).');
md.push('');

fs.mkdirSync(outDir, { recursive: true });
const mdPath = path.join(outDir, `sticktime-${start}.md`);
const csvPath = path.join(outDir, `sticktime-${start}.csv`);
fs.writeFileSync(mdPath, md.join('\n'), 'utf8');
fs.writeFileSync(csvPath, toCsv([...main, ...notOpen]), 'utf8');
log(`Wrote ${mdPath}`);
log(`Wrote ${csvPath}`);
log(`Wrote ${writeCalendar(outDir, { sessions: [...main, ...notOpen], generatedAt: nowLocal, start, end, kidAge, gaps })}`);
log(`${main.length} sessions open/unclear, ${notOpen.length} not open (appendix).`);

if (printDays > 0) {
  const cutoff = addDays(today, printDays - 1);
  const soon = main.filter((s) => s.date <= cutoff);
  console.log(`\nNext ${printDays} days (${today} to ${cutoff}): ${soon.length} sessions\n`);
  console.log(toMarkdownTable(soon));
}

// A failed rink or an empty run still writes the files above, but exits non-zero so the
// cloud refresh (.github/workflows/refresh.yml) keeps the last good page live instead of
// publishing one with a rink missing.
if (failed.length || all.length === 0) {
  log(`NOT OK: ${failed.length ? 'failed: ' + failed.join(', ') : 'no sessions found at all'}`);
  process.exitCode = 1;
}
