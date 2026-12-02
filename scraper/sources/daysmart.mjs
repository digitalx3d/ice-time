// AZ Ice (Gilbert, Arcadia and Peoria) run on DaySmart Recreation "Dash".
// The Dash web app is a single-page app that reads a public JSON:API at
// api.daysmartrecreation.com/v1. We read the same endpoints directly; no login needed.
//
// Note: azice.com, azicegilbert.com and azicearcadia.com (the WordPress marketing sites)
// refuse automated connections, but the booking data does not live there anyway.

import { fetchJson, dayName, prettyTime, stripHtml, eligibility, seriesText } from '../lib.mjs';

const API = 'https://api.daysmartrecreation.com/v1';
const APP = 'https://apps.daysmartrecreation.com/dash/x/#/online';

export const DAYSMART_RINKS = [
  { company: 'azice', facilityId: 2, rink: 'AZ Ice Gilbert', phone: '480-503-7080' },
  { company: 'azice', facilityId: 3, rink: 'AZ Ice Arcadia', phone: '602-957-9966' },
  { company: 'azice', facilityId: 1, rink: 'AZ Ice Peoria', phone: '623-334-1200' },
];

// Event types worth pulling: k = "Camp" (AZ Ice books stick time, freestyle, pickup and real
// camps under this), 13 = "Stick & Puck", 19 = "Pick Up Hockey", 9 = legacy "Sticktime",
// c = "Class", 16 = "SRR Camp", 17 = "AZ Ice Academy" (the last three for clinics and camps).
const EVENT_TYPES = ['k', '13', '19', '9', 'c', '16', '17'];

// What counts as open-practice ice. Matched against the program (team) name.
const INCLUDE = [
  { re: /shooters?\b/i, type: 'Shooters for goalie session' },
  { re: /stick\s*-?\s*time|sticktime/i, type: 'Stick time' },
  { re: /stick\s*(?:&|and|n'?)\s*puck/i, type: 'Stick and puck' },
  { re: /pick\s*-?\s*up\s*hockey|pickup/i, type: 'Pickup / open hockey' },
  { re: /open\s*hockey|drop\s*-?\s*in/i, type: 'Pickup / open hockey' },
  { re: /old\s*timers/i, type: 'Pickup / open hockey' },
];
// Coached or structured sessions are out, even if the name also matches above.
const EXCLUDE = /clinic|class|camp|lesson|learn|power skat|skills(?!.*shooters)|freestyle|figure|coaches corner/i;

// Clinics and camps (shown behind the page's "Show clinics and camps" toggle). Hockey skill
// sessions only: learn to skate and its hockey track (Hockey 1-4, Hockey Tots, Learn to Play,
// Mini Mites), figure skating, adult classes, homeschool programs, goalie-only sessions and
// Coaches Corner (private lessons) stay out.
const CLINIC_INCLUDE = /skills|drills|clinic|camp|power\s*skat|shooting|stickhandl|academy|development/i;
const CLINIC_EXCLUDE =
  /learn|lts|try hockey|mini mite|cubs|\btots?\b|snowplow|basic \d|free\s*skate|freestyle|figure|ballet|jump|spin|artistry|dance|adult|homeschool|goalie|coaches corner|hockey skating skills \d|hockey \d|intro|parent|ice breakers|show/i;

function classify(name) {
  if (!name) return null;
  const hit = INCLUDE.find((x) => x.re.test(name));
  if (hit && !(EXCLUDE.test(name) && !/shooters/i.test(name))) return { type: hit.type, kind: 'open' };
  if (CLINIC_INCLUDE.test(name) && !CLINIC_EXCLUDE.test(name)) {
    const kind = /camp|skills\s*(?:&|and)\s*drills/i.test(name) ? 'camp' : 'clinic';
    return { type: kind === 'camp' ? 'Hockey camp' : 'Hockey clinic', kind };
  }
  return null;
}

async function fetchAllEvents({ company, facilityIds, start, end, log }) {
  const all = [];
  const included = new Map();
  for (let page = 1; ; page++) {
    const qs = new URLSearchParams({
      'cache[save]': 'false',
      'page[size]': '100',
      'page[number]': String(page),
      sort: 'start',
      include: 'summary,resource,homeTeam.ageRange,homeTeam.product,homeTeam.league,homeTeam.season',
      'filter[start_date__gte]': start,
      'filter[start_date__lte]': end,
      'filter[unconstrained]': '1',
      'filter[resource.facility_id__in]': facilityIds.join(','),
      'filter[publish]': 'true',
      'filter[event_type_id__in]': EVENT_TYPES.join(','),
      company,
    });
    const j = await fetchJson(`${API}/events?${qs}`);
    for (const inc of j.included || []) included.set(`${inc.type}:${inc.id}`, inc);
    all.push(...(j.data || []));
    const last = j.meta?.page?.['last-page'] ?? 1;
    log(`  DaySmart ${company}: page ${page} of ${last}`);
    if (page >= last) break;
  }
  return { events: all, included };
}

export async function scrapeDaySmart({ start, end, today, nowLocal, kidAge, log }) {
  const sessions = [];
  const byCompany = new Map();
  for (const r of DAYSMART_RINKS) {
    if (!byCompany.has(r.company)) byCompany.set(r.company, []);
    byCompany.get(r.company).push(r);
  }

  for (const [company, rinks] of byCompany) {
    const { events, included } = await fetchAllEvents({
      company,
      facilityIds: rinks.map((r) => r.facilityId),
      start,
      end,
      log,
    });
    const get = (type, id) => (id == null ? null : included.get(`${type}:${id}`)?.attributes ?? null);

    for (const ev of events) {
      const a = ev.attributes;
      const team = get('teams', ev.relationships?.homeTeam?.data?.id);
      const summary = get('event-summaries', ev.id);
      const name = team?.name || summary?.name || a.desc || '';
      const cls = classify(name);
      if (!cls) continue;
      const { type, kind } = cls;
      if (a.end <= nowLocal) continue; // already over

      const resource = get('resources', a.resource_id);
      const rink = rinks.find((r) => r.facilityId === resource?.facility_id);
      if (!rink) continue;

      const teamRel = ev.relationships?.homeTeam?.data?.id
        ? included.get(`teams:${ev.relationships.homeTeam.data.id}`)?.relationships
        : null;
      const ageRange = get('age-ranges', teamRel?.ageRange?.data?.id);
      const product = get('products', teamRel?.product?.data?.id);
      const league = get('leagues', teamRel?.league?.data?.id);
      const season = get('seasons', teamRel?.season?.data?.id);

      const date = a.start.slice(0, 10);
      const startT = a.start.slice(11, 16);
      const endT = a.end.slice(11, 16);

      // Ages
      const minB = league?.min_birthdate?.slice(0, 10) || null;
      const maxB = league?.max_birthdate?.slice(0, 10) || null;
      const rangeLabel = ageRange
        ? ageRange.min_age || ageRange.max_age
          ? `${ageRange.name} (${ageRange.min_age || 0}${ageRange.max_age ? '-' + ageRange.max_age : '+'})`
          : `${ageRange.name} (no age limit listed)`
        : 'No age rule listed';
      const elig = eligibility({
        kidAge,
        today,
        minAge: ageRange?.min_age || null,
        maxAge: ageRange?.max_age || null,
        minBirthdate: minB && minB > '1900-01-01' ? minB : null,
        maxBirthdate: maxB,
        label: rangeLabel,
      });
      if (!ageRange && !maxB) elig.status = 'unclear';

      // Booking: online only if the season allows online sign-up and the session takes drop-ins.
      const onlineSeason = season?.online_registration_enabled === true;
      const dropIns = summary?.allows_drop_ins === true;
      const regStatus = summary?.registration_status || '';
      const bookableOnline = onlineSeason && dropIns;

      let url, urlLabel;
      if (bookableOnline) {
        url = `${APP}/${company}/event-registration?date=${date}&facility_ids=${rink.facilityId}`;
        urlLabel = 'Book (drop-in page)';
      } else {
        url = `${APP}/${company}/calendar?facility_ids=${rink.facilityId}&start=${date}&end=${date}`;
        urlLabel = 'View on calendar';
      }

      // Spots
      let spots = 'Not shown';
      if (summary && summary.composite_capacity > 0) {
        spots = `${Math.max(0, summary.open_slots)} of ${summary.composite_capacity}`;
      }

      // Notes
      const notes = [];
      if (!bookableOnline) notes.push(`No online sign-up for this session; call the rink (${rink.phone}) or ask at the front desk`);
      else if (regStatus === 'upcoming' && season?.signup_start)
        notes.push(`Online sign-up opens ${season.signup_start.slice(0, 10)}`);
      else if (regStatus === 'closed') notes.push('Online sign-up closed for this session');
      const desc = stripHtml(
        [team?.best_description, league?.description, season?.description].filter(Boolean).join(' '),
      );
      notes.push(...compactRules(desc));
      if (/^mission\b/i.test(name)) notes.push('The name suggests it may be held for Mission AZ club players; check with the rink before booking');
      if (kind !== 'open') notes.push(...compactClinic(desc));
      if (/shooters/i.test(name)) notes.push('Shooters for the goalie clinic; goalies sign up for the clinic separately ($17.50)');
      if (bookableOnline) notes.push('Pre-pay online with a DaySmart account; non-refundable');

      sessions.push({
        rink: rink.rink,
        date,
        day: dayName(date),
        start: startT,
        end: endT,
        time: `${prettyTime(startT)}-${prettyTime(endT)}`,
        kind,
        type,
        programName: name,
        ages: elig.label,
        eligibility: elig.status,
        price: product?.price != null ? `$${Number(product.price).toFixed(2)}` : 'Not shown',
        spots,
        url,
        urlLabel,
        notes: dedupe(notes).join('. ').replace(/\.\./g, '.'),
        source: 'daysmart',
        sourceId: ev.id,
        teamId: ev.relationships?.homeTeam?.data?.id || name,
      });
    }
  }
  addCampSeries(sessions);
  return { sessions, gaps: describeGaps(sessions, end) };
}

// A camp booked as one program over several days: tell the reader the date range. DaySmart
// gives one price per program and does not say whether it is per day or for the whole camp.
function addCampSeries(sessions) {
  const groups = new Map();
  for (const s of sessions) {
    if (s.kind !== 'camp') continue;
    const k = `${s.rink}|${s.teamId}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(s);
  }
  for (const list of groups.values()) {
    const dates = list.map((s) => s.date);
    const n = new Set(dates).size;
    const price = list[0].price;
    const total =
      n > 1 && /^\$/.test(price)
        ? `Price in the booking system: ${price}. It does not say whether that is per day or for the whole camp (${n} days at ${price} would be $${(n * Number(price.slice(1))).toFixed(2)})`
        : '';
    for (const s of list) s.series = seriesText(dates, total);
  }
}

function compactClinic(desc) {
  const out = [];
  const m = desc.match(/(?:for|open to)\s+(intermediate[^.]*?players|all ages[^.]*?levels)/i);
  if (m) out.push(m[0].replace(/^./, (c) => c.toUpperCase()));
  return out;
}

// Turn the rink's free-text rules into short cues that fit in a table cell.
function compactRules(desc) {
  const out = [];
  if (/full (hockey )?(gear|equipment)/i.test(desc)) out.push('Full gear');
  if (/own pucks|bring.*pucks|BYOP/i.test(desc)) out.push('Bring your own pucks');
  if (/no coaching/i.test(desc)) out.push('No coaching');
  if (/goalies (are )?(no charge|free)/i.test(desc)) out.push('Goalies free');
  const max = desc.match(/(\w+(?:-\w+)?) skaters maximum/i);
  if (max) out.push(`${max[1]} skaters max`);
  return out;
}

function dedupe(arr) {
  return [...new Set(arr.map((s) => s.trim().replace(/[.!]+$/, '')))].filter(Boolean);
}

function describeGaps(sessions, end) {
  const gaps = [];
  for (const r of DAYSMART_RINKS) {
    const mine = sessions.filter((s) => s.rink === r.rink && s.eligibility === 'open' && s.kind === 'open');
    const lastDate = mine.map((s) => s.date).sort().pop();
    if (!lastDate) gaps.push(`${r.rink}: no open-to-kids sessions found in the window.`);
    else if (lastDate < end)
      gaps.push(
        `${r.rink}: last session posted is ${lastDate}; nothing published yet after that (the next month's schedule is usually posted mid-month).`,
      );
  }
  return gaps;
}
