// Mountain America Community Iceplex (MACI, inside Mullett Arena, Tempe) runs on Sportified
// at mullett.sportified.net. Program pages (e.g. /pages/hockey/sticktime) are plain
// server-rendered HTML with a table of the next few sessions. Each session that is open for
// sign-up links to a /products/<id> page that shows live spots ("Skater 21 of 24 available").
//
// The full /schedule page sits behind a Cloudflare bot check. We do not try to get around
// it; we only read the program pages, which list the upcoming sessions (about six at a time).

import { fetchText, dayName, prettyTime, to24h, stripHtml, eligibility } from '../lib.mjs';

const BASE = 'https://mullett.sportified.net';
const RINK = 'Mountain America Community Iceplex (Tempe)';

const PAGES = [
  {
    path: '/pages/hockey/sticktime',
    type: 'Stick time (all ages)',
    ages: { label: 'All ages; full gear required for 17 and under', minAge: null },
  },
  {
    path: '/pages/hockey/adult-open-hockey',
    type: 'Pickup / open hockey',
    ages: { label: 'Adults 18+ only, ID required', minAge: 18 },
  },
  {
    path: '/pages/hockey/flow-hockey',
    type: 'Flow hockey (structured drop-in game)',
    ages: { label: 'Adults 18+ only', minAge: 18 },
  },
  {
    // Clinics toggle only. The same table also lists "Hustle & Flow" adult sessions; rowFilter
    // keeps just the power skate class.
    path: '/pages/hockey/power-skate-camps',
    type: 'Power skating class (XSkate Fit)',
    kind: 'clinic',
    rowFilter: (name) => /power skate/i.test(name) && !/adult|hustle/i.test(name),
    ages: { label: 'Ages 6 and up; previous hockey skating experience and full gear required', minAge: 6 },
    notes: ['60-minute coached power skating class, youth and adults grouped by age and skill', 'Full gear required'],
  },
];

function parseRows(html) {
  const table = html.match(/<table class="ui celled table">([\s\S]*?)<\/table>/);
  if (!table) return [];
  const rows = [];
  for (const tr of table[1].matchAll(/<tr>\s*<td class="collapsing">([\s\S]*?)<\/tr>/g)) {
    const cells = [...('<td class="collapsing">' + tr[1]).matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => m[1]);
    if (cells.length < 3) continue;
    const dateText = stripHtml(cells[0]); // "Tue 12/1/26"
    const timeText = stripHtml(cells[1]); // "3:30 pm - 5:00 pm"
    const product = cells[2].match(/href="(\/products\/\d+)"/);
    const name = stripHtml(cells[2].replace(/<a[\s\S]*?<\/a>/g, ''));
    const dm = dateText.match(/(\d{1,2})\/(\d{1,2})\/(\d{2})/);
    const tm = timeText.split('-').map((s) => to24h(s));
    if (!dm || !tm[0] || !tm[1]) continue;
    const date = `20${dm[3]}-${dm[1].padStart(2, '0')}-${dm[2].padStart(2, '0')}`;
    rows.push({ date, start: tm[0], end: tm[1], name, productPath: product?.[1] || null });
  }
  return rows;
}

function parseGeneralInfo(html) {
  const text = stripHtml(html.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<style[\s\S]*?<\/style>/g, ''));
  const price = text.match(/\$(\d+(?:\.\d{2})?)\s*per (?:player|skater)/i)?.[1];
  const goaliesFree = /free for goalies|goalies are free/i.test(text);
  return { price: price ? `$${Number(price).toFixed(2)}` : null, goaliesFree };
}

// Product page: "Options Goalie 4 of 4 available $0.00 Skater 21 of 24 available $17.00 ..."
function parseProduct(html) {
  const text = stripHtml(html.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<style[\s\S]*?<\/style>/g, ''));
  const opt = (label) => {
    const m = text.match(new RegExp(`\\b${label}\\s+(\\d+)\\s+of\\s+(\\d+)\\s+available\\s+\\$(\\d+(?:\\.\\d{2})?)`, 'i'));
    return m ? { left: Number(m[1]), cap: Number(m[2]), price: Number(m[3]) } : null;
  };
  const soldOut = (label) => new RegExp(`\\b${label}\\s+(?:sold out|full|waitlist)`, 'i').test(text);
  return { skater: opt('Skater'), goalie: opt('Goalie'), skaterSoldOut: soldOut('Skater') };
}

export async function scrapeSportified({ start, end, today, nowLocal, kidAge, log }) {
  const sessions = [];
  const gaps = [];
  for (const pg of PAGES) {
    const pageUrl = BASE + pg.path;
    const html = await fetchText(pageUrl);
    log(`  Sportified: ${pg.path}`);
    const rows = parseRows(html).filter((r) => !pg.rowFilter || pg.rowFilter(r.name));
    const info = parseGeneralInfo(html);
    const inWindow = rows.filter((r) => r.date >= start && r.date <= end && `${r.date}T${r.end}` > nowLocal);

    const lastListed = rows.map((r) => r.date).sort().pop();
    if (!pg.kind && rows.length >= 6 && lastListed && lastListed < end && pg.ages.minAge == null) {
      gaps.push(
        `${RINK}: its stick time page only lists the next ${rows.length} sessions (through ${lastListed}). ` +
          `Anything after that is not visible to the scraper yet; re-run weekly to pick it up.`,
      );
    }

    for (const r of inWindow) {
      const elig = eligibility({ kidAge, today, minAge: pg.ages.minAge, label: pg.ages.label });
      let spots = 'Not shown';
      let price = info.price || 'Not shown';
      let url = pageUrl;
      let urlLabel = 'Session page';
      const notes = [...(pg.notes || [])];

      if (r.productPath) {
        url = BASE + r.productPath;
        urlLabel = 'Book';
        const p = parseProduct(await fetchText(url));
        if (p.skater) {
          spots = `${p.skater.left} of ${p.skater.cap} skater`;
          price = `$${p.skater.price.toFixed(2)}`;
        } else if (p.skaterSoldOut) spots = 'Skater spots full';
        if (p.goalie) notes.push(`Goalies ${p.goalie.price ? '$' + p.goalie.price.toFixed(2) : 'free'} (${p.goalie.left} of ${p.goalie.cap} goalie spots left)`);
      } else {
        notes.push('Online sign-up link not posted yet; it appears on the session page closer to the date');
      }
      if (info.goaliesFree && !notes.some((n) => /^Goalies/.test(n))) notes.push('Goalies free');
      if (!pg.kind && pg.ages.minAge == null) {
        notes.push('Online registration only (can register on your phone at the rink if spots remain)');
        notes.push('Own gear, no rentals; bring your own pucks; no Gretzky/Jofa helmets; no lessons or team drills');
      }

      sessions.push({
        rink: RINK,
        date: r.date,
        day: dayName(r.date),
        start: r.start,
        end: r.end,
        time: `${prettyTime(r.start)}-${prettyTime(r.end)}`,
        kind: pg.kind || 'open',
        type: pg.type,
        programName: r.name,
        ages: elig.label,
        eligibility: elig.status,
        price,
        spots,
        url,
        urlLabel,
        notes: notes.join('. '),
        source: 'sportified',
        sourceId: r.productPath || `${r.date}T${r.start}`,
      });
    }
  }
  return { sessions, gaps };
}
