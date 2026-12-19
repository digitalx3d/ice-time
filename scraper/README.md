# Stick time scraper

Builds one table of stick time, stick and puck, goalie/shooter and open hockey sessions, plus
youth clinics and camps, at:

- Ice Den Chandler (SportsEngine sign-up pages; clinics and camps only right now)
- Mountain America Community Iceplex, Tempe (Sportified, mullett.sportified.net)
- AZ Ice Arcadia (DaySmart booking system)
- Coyotes Community Ice Center, Mesa (hand-typed clinic pages; clinics only)
- AZ Ice Gilbert (DaySmart booking system)
- Ice Den Scottsdale (SportsEngine sign-up pages)
- AZ Ice Peoria (DaySmart booking system)

Each session is checked against a skater's age (13 by default). Sessions the boys can join
go in the main table; clinics and camps get their own section; adult-only sessions go in a
short appendix.

## School hours (edit each semester)

`scraper/school-calendar.json` holds the school week, breaks and early-release days, and the
travel numbers: minutes to get gear on (20) and off (15), a shower (20), home to school (16), and
one drive time per rink. The drive times come from Google Maps for a school-day morning and
afternoon, taking the top of Google's "typically" range (see `_howToEdit` in the file). The calendar page's two school switches ("Hide
sessions during school" and "Hide sessions too close to school") read it, and so does the count in
the markdown summary. Edit it for a new semester and re-run; no code changes. The run stops with a
plain message if the file is malformed. It deliberately names no school, address or neighborhood:
the repo and the page are public.

"Too close to school" on a school day means:

- **Morning:** session end, plus gear off, plus the drive home from that rink, plus the shower, plus
  the drive to school, lands after the bell. How early the session starts doesn't matter.
- **Afternoon:** school's end, plus the drive to that rink, plus gear on, lands after the session
  starts. The drive from school uses the home-to-rink number (they're in the same neighborhood).

Adult-only sessions are never hidden by either school switch; they are for a parent, not the boys.
`schoolTimes` and `schoolConflict` in `calendar.mjs` hold the rule, and the page embeds that same
code, so the summary count and the page always agree.

## Favorites

Tap a session, then "Add to favorites" to star it. Stars are saved in that phone's browser only
(no accounts, nothing sent anywhere), so each family member has their own. "Favorites only" in the
filter panel shows just the starred sessions and ignores every other switch. "Share my picks" makes
a link like `.../#picks=gi2612050630o.te2612061530o`; opening it shows those picks with an "Add
these to my favorites" button. The picks ride in the part of the link after `#`, which browsers
never send to the server.

Each star is keyed by rink, date, start time and kind (open ice, clinic, camp), not by row
position, so stars survive every refresh. A session that moves to a new time, or disappears, shows
as "no longer listed" until its date passes. Stars drop off on their own once their date is past.

## Re-run it (weekly)

From `Z:\Github\iceTimeOpportunities`:

```
node scraper/run.mjs --print-days 14
```

That covers today through 33 days out and writes:

- `data/sticktime-<today>.md` (the table to read)
- `data/sticktime-<today>.csv` (same data, opens in Excel or Google Sheets)
- `data/sticktime-calendar.html` (calendar page; double-click to open. Same file name every run, so a bookmark keeps working. To rebuild it from the newest CSV without scraping: `node scraper/calendar.mjs`)

and prints the next 14 days to the screen. Takes about 15 seconds. Needs Node 18 or newer;
no `npm install`, no browser, no logins.

Options:

| Option | Default | Meaning |
|---|---|---|
| `--start YYYY-MM-DD` | today (Arizona time) | First day to include |
| `--end YYYY-MM-DD` | start plus 33 days | Last day to include |
| `--kid-age N` | 13 | Age used for the eligibility check |
| `--print-days N` | off | Also print the next N days as a table |
| `--out DIR` | `data/` | Where to write the files |

## Published copy

`.github/workflows/refresh.yml` runs the same scrape on GitHub's servers every Monday and
Thursday at 6:00 am Arizona time, and on demand from the repo's Actions tab ("Run workflow").
It publishes the calendar page to GitHub Pages as `index.html`, with a robots.txt and a
noindex tag so search engines skip it. The page shows a yellow warning once its data is more
than five days old. Only `scraper/` and `.github/` are in the repo (see `.gitignore`).

### When a rink can't be read

No single rink stops the publish. Each run also writes `sessions.json` (every source's raw
sessions and the date they were read), and the cloud refresh publishes it next to the page.
The next run downloads it back (`--previous`), and for any rink that fails it reuses that
rink's last good sessions, minus any that have already finished. The page then says so at the
top, per rink: "Ice Den Chandler and Ice Den Scottsdale: couldn't refresh, showing schedule
from Dec 1." Once that read is more than five days old the note adds a warning, and each
carried session's popup says to check with the rink. Stars on carried sessions keep working.

Only a run where every rink fails exits non-zero: the deploy is skipped, the last good page
stays up, and GitHub emails the failure. Fallback order for a failed rink, newest read wins:
the `--previous` file, the `sessions.json` a local run left in `--out`, then
`scraper/seed-sessions.json` (a one-time bootstrap holding the Dec 1 Ice Den and Mesa read).
Never rename a source id in `run.mjs` (`azice`, `tempe`, `iceden`, `mesa`): it is the key the
next run looks up. `sessions.json` holds only public rink schedules, nothing personal.

## How it reads each rink

- **AZ Ice (Gilbert, Arcadia, Peoria):** the public JSON feed behind DaySmart's booking pages
  (`api.daysmartrecreation.com/v1`, company `azice`, facility 1 is Peoria, 2 is Gilbert, 3 is Arcadia).
  Clinics and camps come from the same feed (event types Class, Camp, SRR Camp, AZ Ice Academy),
  minus learn to skate and its hockey levels, figure skating, adult and goalie-only programs.
  Ages come from the program's age range and birthdate limits; price from the program's
  product; spots from the session summary. This is the same data the booking page shows.
- **Mountain America Community Iceplex:** the server-rendered program pages
  (`/pages/hockey/sticktime`, `/adult-open-hockey`, `/flow-hockey`). Spots come from each
  session's `/products/<id>` page once sign-up is open. The full `/schedule` page sits
  behind a Cloudflare bot check, which we do not try to get around, so only the next
  six or so sessions per program are visible on any run. The power skate class
  (`/power-skate-camps`) feeds the clinics view.
- **Ice Den Chandler and Scottsdale:** SportsEngine sites. Youth stick time and youth clinics
  are read from the public welcome page of each sign-up form linked from the rink's youth
  hockey and skills clinic pages (a table of date, division, time). Only the boys' division
  (Bantam, or the Advanced clinic level) is kept. Camps come from the cards on each rink's
  camps page; they are run by outside companies and list dates but not times, so they show as
  all-day entries. Adult stick time and adult open hockey (18 and over) come from the
  "SCHEDULE" box on each rink's adult pages, read through that box's public iCal feed
  (`/ical_feed?tags=<page id>`, the box's own "iCal" link; `scraper/ical.mjs` expands the
  repeating events). They are adult-only, so they sit behind "Show adult-only" and ignore the
  school filters. Women's sessions are left out. Booking stays on the rink's page (Mindbody).
  The youth hockey pages have the same feed; it is read as a backup and only adds sessions
  no sign-up form already listed.
- **Coyotes Community Ice Center (Mesa):** no stick time program. Clinics are read from the
  home page ("Date: ... Time: ... Cost: ...") and the clinic pages in its site map. Best
  effort.

The rinks' WordPress sites (azice.com, azicegilbert.com, azicearcadia.com,
mullettarena.com) refuse automated connections, so nothing is read from them.

## Ground rules

Read only. The scraper never logs in, books, registers, or submits a form. It waits one
second between requests. If a rink starts requiring a login to see its schedule, that
rink's section fails with a message and the rest of the run still completes.

## When something breaks

- A rink renames its programs: the include/exclude patterns are at the top of
  `sources/daysmart.mjs` and the page list at the top of `sources/sportified.mjs`.
- AZ Ice adds a rink or changes facility numbers: `DAYSMART_RINKS` in `sources/daysmart.mjs`.
- Sportified changes its page layout: `parseRows` and `parseProduct` in `sources/sportified.mjs`.
- Ice Den moves its pages: the page addresses are in `ICEDEN_RINKS` at the top of `sources/iceden.mjs`.
- Adding a rink to the page: give it a key, a new two-letter code, color and short name in `RINKS`
  at the top of `calendar.mjs` (three spare colors are listed there). Never change an existing
  rink's code: saved stars and shared links use it.
