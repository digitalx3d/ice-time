// Coyotes Community Ice Center (Mesa) posts clinics as hand-written SportsEngine pages. There
// is no stick time program and no booking feed, so this reader only feeds the clinics and camps
// toggle. Text is typed by hand ("Date: Tuesday, December 22nd Time: 10:00-12:50pm Cost:
// $99.00/athlete"), so this is a best-effort reader: anything it can't parse is skipped, and the
// run treats a failure here as a note, not a reason to stop publishing (see run.mjs).

import { fetchText, dayName, prettyTime, stripHtml, eligibility, parseLooseRange, monthNumber, inferDate } from '../lib.mjs';

const BASE = 'https://www.coyotescommunityicecenter.com';
export const CCIC_RINK = 'Coyotes Community Ice Center (Mesa)';

// Page slugs worth reading (clinic and camp pages) and ones never to read.
const SLUG_INCLUDE = /clinic|camp|skills|power-skat|xmas|break|defense|holiday|spring|fall|summer|thanksgiving/i;
const SLUG_EXCLUDE = /tournament|classic|league|figure|part(y|ies)|public|pro-shop|performance|ice-for-sale|about|rules|calendar|adult|girls|kachina/i;
const TITLE_EXCLUDE = /tournament|3\s*v\.?\s*3|league|adult|girls|women|learn to|figure|show/i;

const MONTHS = 'January|February|March|April|May|June|July|August|September|October|November|December';
// "Date: Tuesday, December 22nd Time: 10:00-12:50pm" and "December 28th, 2026 11:00-12:50pm $69.00"
// and "Tuesday December 22 10:00-10:50am".
const DATE_TIME = new RegExp(
  `(?:Date:\\s*)?(?:(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day,?\\s*)?(${MONTHS})\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s*(\\d{4})?\\s*(?:Time:\\s*)?` +
    `(\\d{1,4}(?::\\d{2})?\\s*(?:a\\.?m\\.?|p\\.?m\\.?)?\\s*-\\s*\\d{1,4}(?::\\d{2})?\\s*(?:a\\.?m\\.?|p\\.?m\\.?))`,
  'gi',
);

function text(html) {
  return stripHtml(html.replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<style[\s\S]*?<\/style>/g, ' '));
}

// "410-510pm" has no colons; put them back before handing it to parseLooseRange.
function range(raw) {
  return parseLooseRange(raw.replace(/\b(\d{1,2})(\d{2})\b(?=\s*(?:-|a|p))/g, '$1:$2'));
}

function cost(t) {
  const m = t.match(/Cost:\s*\$(\d+(?:\.\d{2})?)/i) || t.match(/\$(\d+(?:\.\d{2})?)\s*\/\s*athlete/i) || t.match(/\$(\d+(?:\.\d{2})?)/);
  return m ? `$${Number(m[1]).toFixed(2)}` : 'Not shown';
}

function ages(t) {
  const m = t.match(/AGES?:\s*(\d{1,2})\s*(?:-|to)\s*(\d{1,2})/i);
  return m ? { min: Number(m[1]), max: Number(m[2]) } : null;
}

function found({ title, date, r, price, ageRule, url, ctx }) {
  const elig = ageRule
    ? eligibility({ kidAge: ctx.kidAge, today: ctx.today, minAge: ageRule.min, maxAge: ageRule.max, label: `Ages ${ageRule.min}-${ageRule.max}` })
    : { status: 'unclear', label: 'Ages not listed (youth hockey clinic)' };
  return {
    rink: CCIC_RINK,
    date,
    day: dayName(date),
    start: r.start,
    end: r.end,
    time: `${prettyTime(r.start)}-${prettyTime(r.end)}`,
    kind: /camp/i.test(title) ? 'camp' : 'clinic',
    type: /camp/i.test(title) ? 'Hockey camp' : 'Hockey clinic',
    programName: title,
    ages: elig.label,
    eligibility: elig.status,
    price,
    spots: 'Not shown',
    url,
    urlLabel: 'Clinic page',
    notes: 'Register online through the rink\'s sign-up form (link on the clinic page). Full gear. Players are grouped by skill',
    series: '',
    source: 'ccic',
    sourceId: `${date}-${r.start}-${title}`.replace(/\W+/g, '_'),
  };
}

export async function scrapeCcic(ctx) {
  const { start, end, nowLocal, log } = ctx;
  const sessions = [];
  const gaps = [];
  const keep = (s) =>
    s.date >= start && s.date <= end && `${s.date}T${s.end}` > nowLocal && s.eligibility !== 'not-open' && !TITLE_EXCLUDE.test(s.programName);
  const overlaps = (s) => sessions.some((x) => x.date === s.date && x.start < s.end && s.start < x.end);

  // 1. Home page: the current clinics, each as "<Title>: Date: ... Time: ... Cost: ...".
  const homeHtml = await fetchText(BASE + '/');
  const home = text(homeHtml);
  const infoLinks = [...new Set([...homeHtml.matchAll(/href="(https:\/\/www\.coyotescommunityicecenter\.com\/page\/show\/[^"]+)"[^>]*>\s*REGISTER\/MORE INFO/gi)].map((m) => m[1]))];
  const blocks = home.split(/REGISTER\/MORE INFO!*/i);
  blocks.forEach((b, i) => {
    const m = b.match(new RegExp(`([A-Z][^:]{2,60}):\\s*Date:`));
    if (!m) return;
    // The first block also carries the site header ("... Search Search Winter Break ...").
    const title = m[1].replace(/^.*(?:\bSearch\b|!!)\s*/i, '').trim();
    for (const dm of b.slice(m.index).matchAll(DATE_TIME)) {
      const r = range(dm[4]);
      if (!r) continue;
      const date = inferDate(monthNumber(dm[1]), Number(dm[2]), ctx.today, dm[3]);
      const s = found({ title, date, r, price: cost(b.slice(m.index)), ageRule: ages(b), url: infoLinks[i] || BASE + '/', ctx });
      if (keep(s) && !overlaps(s)) sessions.push(s);
    }
  });
  log(`  Mesa: home page, ${sessions.length} clinic session(s)`);

  // 2. Clinic pages from the site map (catches clinics not featured on the home page). Ages
  // live on these pages, so home-page entries pick them up here too.
  let pages = [];
  try {
    const xml = await fetchText(BASE + '/sitemap.xml');
    pages = [...xml.matchAll(/<loc>([^<]+\/page\/show\/\d+-([^<]+))<\/loc>/g)]
      .filter((m) => SLUG_INCLUDE.test(m[2]) && !SLUG_EXCLUDE.test(m[2]))
      .map((m) => m[1]);
  } catch (err) {
    gaps.push(`${CCIC_RINK}: could not read the site map (${err.message}); only home-page clinics are listed.`);
  }
  pages = [...new Set([...infoLinks, ...pages])].filter((u) => !SLUG_EXCLUDE.test(u.split('/').pop()));
  for (const url of pages) {
    let html;
    try {
      html = await fetchText(url);
    } catch {
      continue;
    }
    const t = text(html);
    const title = stripHtml((html.match(/<title>([^<]*)/i) || [])[1] || '').split('|')[0].trim();
    if (!title || TITLE_EXCLUDE.test(title)) continue;
    const ageRule = ages(t);
    for (const s of sessions) if (s.url === url && ageRule && s.eligibility === 'unclear') Object.assign(s, found({ ...s, title: s.programName, r: s, ageRule, ctx, url }), { price: s.price });
    for (const dm of t.matchAll(DATE_TIME)) {
      const r = range(dm[4]);
      if (!r) continue;
      const date = inferDate(monthNumber(dm[1]), Number(dm[2]), ctx.today, dm[3]);
      const s = found({ title, date, r, price: cost(t.slice(dm.index)), ageRule, url, ctx });
      if (keep(s) && !overlaps(s)) sessions.push(s);
    }
  }
  log(`  Mesa: ${pages.length} clinic page(s) checked, ${sessions.length} clinic session(s) in the window`);
  // Drop entries an age rule found later ruled out.
  return { sessions: sessions.filter(keep), gaps };
}
