// Ice Den Chandler and Ice Den Scottsdale run their websites on SportsEngine (sportngin.com).
// Youth stick time and youth clinics are sold through SportsEngine registration forms, and the
// form's welcome page (public, no login) carries a plain table of dates, divisions and times:
//   "12.26.26 Peewee/Bantam 3:15 p.m. - 3:45 p.m."
// Camps are "call to action" cards on each rink's camps page, mostly run by outside companies,
// with dates but no times; they come through as all-day entries.
//
// Adult stick time and adult open hockey (18+) are not read, because they can't be. Each rink's
// adult stick time and adult open hockey pages carry the rules and price but no dates; the dates
// live only in Mindbody. Checked 2026-12-19: Mindbody's public schedule page
// (clients.mindbodyonline.com/classic/ws) answers every automated read with a Cloudflare
// "Security Check" (HTTP 403, needs JavaScript), and its consumer site loads the schedule from an
// API that requires a token. We do not get around a block, so the page says where to look instead
// (ADULT_NOTE below). If Mindbody ever serves that schedule as plain HTML, read it here and mark
// it eligibility 'not-open' so it lands behind "Show adult-only".
// The rinks' SportsEngine calendar feeds were empty when this was written (2026-12-01).

import { fetchText, dayName, prettyTime, stripHtml, seriesText, monthNumber, inferDate, addDays } from '../lib.mjs';

export const ICEDEN_RINKS = [
  {
    rink: 'Ice Den Chandler',
    base: 'https://www.icedenchandler.com',
    youth: '/page/show/2711738-youth-hockey-programs',
    clinics: '/page/show/2820404-youth-hockey-skills-clinics',
    camps: '/page/show/2791173-hockey-camps',
    adultPages: ['/adult-stick-time', '/adult-open-hockey'],
  },
  {
    rink: 'Ice Den Scottsdale',
    base: 'https://www.icedenscottsdale.com',
    youth: '/page/show/2678497-youth-hockey-programs',
    clinics: '/page/show/2808810-youth-hockey-skills-clinics',
    camps: '/page/show/2678494-hockey-camps',
    adultPages: ['/adult-stick-time', '/adult-open-hockey'],
  },
];

const FORM_RE = /https:\/\/[a-z0-9-]+\.sportngin\.com\/register\/form\/\d+/g;

function pageText(html) {
  return stripHtml(html.replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<style[\s\S]*?<\/style>/g, ' '));
}

// Which session levels a skater of this age belongs in. USA Hockey divisions for 2026-27 by
// birth year: Peewee 2014/2015, Bantam 2012/2013. A 13-year-old is a Bantam. "Advanced" is the
// Ice Den clinic level recommended for house Peewee/Bantam and travel Squirt and up.
function levelFit(level, kidAge) {
  const l = level.toLowerCase();
  const div = kidAge >= 13 && kidAge <= 14 ? 'bantam' : kidAge >= 11 && kidAge <= 12 ? 'peewee' : kidAge >= 9 && kidAge <= 10 ? 'squirt' : null;
  if (!l.trim() || /all\s*(ages|levels)/.test(l)) return 'unclear';
  if (div && l.includes(div)) return 'open';
  if (/advanced/.test(l) && kidAge >= 11) return 'open';
  if (/mite|squirt|peewee|bantam|beginner|intermediate|midget|u\d+|\d+u/.test(l)) return 'no';
  return 'unclear';
}

// Rows like "12.26.26 Peewee/Bantam 3:15 p.m. - 4:00 p.m." (date, level, start, end).
function parseFormRows(text) {
  const rows = [];
  const re = /(\d{1,2})\.(\d{1,2})\.(\d{2,4})\s+([A-Za-z][A-Za-z/&+ -]*?)\s+(\d{1,2}:\d{2})\s*([ap])\.?\s*m\.?\s*-\s*(\d{1,2}:\d{2})\s*([ap])\.?\s*m\.?/gi;
  for (const m of text.matchAll(re)) {
    const to24 = (hm, ap) => {
      let [h, mm] = hm.split(':').map(Number);
      h = (h % 12) + (ap.toLowerCase() === 'p' ? 12 : 0);
      return `${String(h).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
    };
    const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    rows.push({
      date: `${y}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`,
      level: m[4].trim(),
      start: to24(m[5], m[6]),
      end: to24(m[7], m[8]),
    });
  }
  return rows;
}

function formTitle(html) {
  const t = (html.match(/<title>([^<]*)<\/title>/i) || [])[1] || '';
  const parts = stripHtml(t).split('|').map((s) => s.trim());
  return parts.length >= 2 ? parts[parts.length - 2] : parts[0] || 'Registration';
}

function inWindow(date, endT, { start, end, nowLocal }) {
  return date >= start && date <= end && (endT ? `${date}T${endT}` > nowLocal : date >= nowLocal.slice(0, 10));
}

async function readForms({ site, pagePath, kind, ctx }) {
  const sessions = [];
  const gaps = [];
  const pageUrl = site.base + pagePath;
  const html = await fetchText(pageUrl);
  const forms = [...new Set(html.match(FORM_RE) || [])];
  ctx.log(`  Ice Den: ${site.rink} ${kind === 'open' ? 'youth stick time' : 'clinics'} page, ${forms.length} sign-up form(s)`);
  if (!forms.length && kind === 'open') gaps.push(`${site.rink}: no youth stick time sign-up is linked from its youth hockey page right now.`);

  for (const formUrl of forms) {
    const res = await fetchText(formUrl);
    const text = pageText(res);
    const title = formTitle(res);
    if (/not currently available|registration closed|closed on \d/i.test(text) && !/Select an option to continue/i.test(text)) {
      const closed = text.match(/closed on (\d{2}\/\d{2}\/\d{4})/i)?.[1];
      if (kind === 'open')
        gaps.push(
          `${site.rink}: its youth stick time sign-up ("${title}") is closed${closed ? ` (closed ${closed})` : ''}, and no newer one is posted. Youth stick time there runs in seasonal batches.`,
        );
      continue;
    }
    const rows = parseFormRows(text);
    if (!rows.length) {
      gaps.push(`${site.rink}: could not read the dates on "${title}" (${formUrl}); check it by hand.`);
      continue;
    }

    // Price: "$16 per session per player", "$100 per player ... for four (4) x 45-minute sessions",
    // "$18 per skater = 60-minute session".
    const perSession = text.match(/\$(\d+(?:\.\d{2})?)\s*per\s*session/i)?.[1];
    const perPlayer = text.match(/cost is \$(\d+(?:\.\d{2})?)\s*per\s*(?:player|skater)/i)?.[1];
    const goalie = text.match(/\$(\d+(?:\.\d{2})?)\s*per\s*goalie/i)?.[1];

    const fits = rows.map((r) => ({ ...r, fit: levelFit(r.level, ctx.kidAge) })).filter((r) => r.fit !== 'no');
    const mine = fits.filter((r) => inWindow(r.date, r.end, ctx));
    const allDates = fits.map((r) => r.date);
    // A clinic with one price "per player" and several dates at the skater's level is a package.
    const pkg = !perSession && perPlayer && kind !== 'open' && allDates.length > 1 ? perPlayer : null;

    const notes = [];
    notes.push('Register online in advance; no drop-ins. Sign-up closes when full or one hour before');
    if (/CDP Initiation/i.test(text)) notes.push('Players must have finished the Coyotes Development Program (CDP) Initiation program');
    if (/house\s*\/\s*travel|house\/recreational/i.test(text) || kind === 'open')
      notes.push('Coached session for house and travel players: drills, then scrimmage. Bring a white and a black jersey');
    if (/full (hockey )?(gear|equipment)/i.test(text)) notes.push('Full gear');
    if (/goalies are free|goalies (are )?free/i.test(text)) notes.push('Goalies free');
    else if (goalie) notes.push(`Goalies $${goalie}`);
    if (/no refunds/i.test(text)) notes.push('No refunds');

    const one = perSession || perPlayer;
    let price = one ? `$${Number(one).toFixed(2)}` : 'Not shown';
    let series = '';
    if (pkg) {
      const n = allDates.length;
      price = `$${Number(pkg).toFixed(2)} for all ${n} sessions`;
      series = seriesText(allDates, `Sold as one package: $${Number(pkg).toFixed(2)} for all ${n} sessions`);
    }

    for (const r of mine) {
      const levelNote = /advanced/i.test(r.level) ? ' (recommended for house Peewee and Bantam, travel Squirt and up)' : '';
      sessions.push({
        rink: site.rink,
        date: r.date,
        day: dayName(r.date),
        start: r.start,
        end: r.end,
        time: `${prettyTime(r.start)}-${prettyTime(r.end)}`,
        kind,
        type: kind === 'open' ? 'Youth stick time (coached)' : 'Hockey clinic',
        programName: `${title}: ${r.level}`,
        ages: `${r.level} level${levelNote}`,
        eligibility: r.fit === 'open' ? 'open' : 'unclear',
        price,
        spots: 'Not shown',
        url: formUrl,
        urlLabel: 'Register (Ice Den sign-up page)',
        notes: notes.join('. '),
        series,
        source: 'iceden',
        sourceId: `${formUrl.split('/').pop()}-${r.date}-${r.start}`,
      });
    }
  }
  return { sessions, gaps };
}

// Camp cards: "MC Hockey Holiday Skills  December 26 - 28  2026  Registration Open", with the
// card's link inside an inline script. Times are on the camp company's own site, so each camp
// day comes through as an all-day entry.
async function readCamps({ site, ctx }) {
  const sessions = [];
  const gaps = [];
  const pageUrl = site.base + site.camps;
  const html = await fetchText(pageUrl);
  const links = new Map();
  for (const m of html.matchAll(/callToAction-(\d+)\s*\.sn-call-to-action",\s*url:\s*"([^"]+)"/g)) {
    try {
      links.set(m[1], decodeURIComponent(m[2]));
    } catch {
      links.set(m[1], '');
    }
  }
  ctx.log(`  Ice Den: ${site.rink} camps page, ${links.size} camp card(s)`);
  for (const [id, link] of links) {
    const idAt = html.indexOf(`id="callToAction-${id}"`);
    if (idAt < 0) continue;
    const at = html.lastIndexOf('<', idAt); // start of the card's own tag, so no attribute text leaks in
    const scriptAt = html.indexOf(`callToAction-${id} .sn-call-to-action`, at + 10);
    const text = stripHtml(html.slice(at, scriptAt > at ? scriptAt : at + 3000).replace(/<script[\s\S]*$/, ''));
    const dm = text.match(
      /\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2})(?:\s*(?:-|&|and|to)\s*(?:(January|February|March|April|May|June|July|August|September|October|November|December)\s+)?(\d{1,2}))?\s*,?\s*(\d{4})?/,
    );
    if (!dm) continue;
    const title = text.slice(0, dm.index).replace(/^[^A-Za-z]+/, '').trim().replace(/\s+/g, ' ');
    if (!title || /junior|exposure|adult|girls|women|goalie/i.test(title)) continue;
    const first = inferDate(monthNumber(dm[1]), Number(dm[2]), ctx.today, dm[5]);
    let last = first;
    if (dm[4]) last = inferDate(monthNumber(dm[3] || dm[1]), Number(dm[4]), ctx.today, dm[5]);
    if (last < first || addDays(first, 21) < last) last = first;
    const dates = [];
    for (let d = first; d <= last; d = addDays(d, 1)) dates.push(d);
    const sold = /sold out|full|waitlist/i.test(text);

    // Outside camp companies' links break between seasons; fall back to the rink's camps page.
    let url = link;
    let linkNote = '';
    if (url && dates.some((d) => inWindow(d, null, ctx))) {
      try {
        await fetchText(url);
      } catch {
        url = pageUrl;
        linkNote = "The camp company's own link was broken at the last check, so this links to the rink's camps page";
      }
    }
    if (!url) url = pageUrl;

    for (const d of dates) {
      if (!inWindow(d, null, ctx)) continue;
      sessions.push({
        rink: site.rink,
        date: d,
        day: dayName(d),
        start: '',
        end: '',
        allDay: true,
        time: 'All day',
        kind: 'camp',
        type: 'Hockey camp',
        programName: title.replace(/\b([A-Z])([A-Z]+)\b/g, (w, a, b) => (w.length > 3 ? a + b.toLowerCase() : w)),
        ages: "Not listed on the rink's page; check the camp's page",
        eligibility: 'unclear',
        price: "See the camp's page",
        spots: sold ? 'Full' : 'Not shown',
        url,
        urlLabel: "Camp's page",
        notes: [
          "Run by an outside camp company at this rink. Daily times, ages and price are on the camp's page",
          linkNote,
        ]
          .filter(Boolean)
          .join('. '),
        series: seriesText(dates, ''),
        source: 'iceden-camp',
        sourceId: `${id}-${d}`,
      });
    }
  }
  return { sessions, gaps };
}

// Shown in the page's "what couldn't be read" list, so the missing adult sessions are explained.
const ADULT_NOTE =
  "Ice Den Chandler and Ice Den Scottsdale adult stick time and adult open hockey: the dates are only in Mindbody, the rinks' booking system, which turns automated readers away, so they are not on this calendar. Check " +
  ICEDEN_RINKS.map((r) => r.adultPages.map((p) => r.base + p).join(' and ')).join(', or ') +
  ' (each has a "Book adult hockey sessions" link).';

export async function scrapeIceDen(ctx) {
  const sessions = [];
  const gaps = [ADULT_NOTE];
  for (const site of ICEDEN_RINKS) {
    // One after another, never in parallel, so the one-request-per-second pacing holds.
    for (const part of [
      () => readForms({ site, pagePath: site.youth, kind: 'open', ctx }),
      () => readForms({ site, pagePath: site.clinics, kind: 'clinic', ctx }),
      () => readCamps({ site, ctx }),
    ]) {
      const r = await part();
      sessions.push(...r.sessions);
      gaps.push(...r.gaps);
    }
  }
  return { sessions, gaps };
}
