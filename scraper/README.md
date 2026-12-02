# Stick time scraper

Builds one table of stick time, stick and puck, goalie/shooter and open hockey sessions at:

- AZ Ice Gilbert (DaySmart booking system)
- AZ Ice Arcadia (DaySmart booking system)
- Mountain America Community Iceplex, Tempe (Sportified, mullett.sportified.net)

Each session is checked against a skater's age (13 by default). Sessions the boys can join
go in the main table; adult-only sessions go in a short appendix.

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
noindex tag so search engines skip it. If any rink fails, the run stops before publishing and
the last good page stays up. The page shows a yellow warning once its data is more than five
days old. Only `scraper/` and `.github/` are in the repo (see `.gitignore`).

## How it reads each rink

- **AZ Ice (Gilbert, Arcadia):** the public JSON feed behind DaySmart's booking pages
  (`api.daysmartrecreation.com/v1`, company `azice`, facility 2 is Gilbert, 3 is Arcadia).
  Ages come from the program's age range and birthdate limits; price from the program's
  product; spots from the session summary. This is the same data the booking page shows.
- **Mountain America Community Iceplex:** the server-rendered program pages
  (`/pages/hockey/sticktime`, `/adult-open-hockey`, `/flow-hockey`). Spots come from each
  session's `/products/<id>` page once sign-up is open. The full `/schedule` page sits
  behind a Cloudflare bot check, which we do not try to get around, so only the next
  six or so sessions per program are visible on any run.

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
