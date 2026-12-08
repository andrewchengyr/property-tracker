# Singapore Property Tracker

**Read [PLAN.md](PLAN.md) before changing anything.** It records what was built,
the API behaviour discovered only by checking real output, and the design rules
being deliberately held — none of which is recoverable from the source alone.
Several bugs here recurred because a rule was applied in one place and not
another; §5 and §7 of that file list them.

Live: <https://andrewchengyr.github.io/property-tracker/> · refreshed weekly by
GitHub Actions (Mon 04:00 SGT).

## Quick orientation

```bash
.venv/bin/python -m pytest tests/ -q          # 199 tests, offline, ~0.8s
.venv/bin/python -m ingest.run --from-fixtures # offline run, no credentials
.venv/bin/python -m ingest.run                 # live run
python3 -m http.server 8123 --directory web    # then open localhost:8123
```

Add or remove properties by editing `config/watchlist.yaml` — no code changes.

## Things that will bite you

- **`data/transactions.db` is committed and must never be deleted or
  gitignored.** URA serves a rolling 5-year window; this archive is the only
  copy of anything older. `ingest/store.py` has no `DELETE`, by design.
- **Bump `?v=N` on both asset links in `web/index.html`** whenever `app.js` or
  `style.css` changes, or browsers serve a stale script against fresh markup.
- **`git pull` before local work.** The weekly bot commits refreshed data even
  when nothing changed, because `data.json` carries a timestamp.
- **Sources degrade, they never crash the run.** Keep it that way — this has
  been violated twice and both times took down unrelated sources.
- **The Sale / Rent chip beside Type switches the basis of every number.**
  Gross yield and the price phase stay sale-based in both modes on purpose —
  reading yield from the active basis divides rent by rent and reports 1200%
  on every marker. Everything that differs between the two lives in `BASES`;
  keep it there rather than adding `isRent()` checks. §13.
- **Anything that reads the filters must be added to `refreshDetailViews()`.**
  It refreshes the property panel, the compare drawer *and* the school
  catchment table, and all three filter paths end there — `applyFilters`,
  `setSource` and `setBasis`. A view left out of it silently shows stale numbers after a
  filter change — this exact bug has shipped twice. §12.3.
- **Rental coverage is partial and always will be** — ~18% of properties have
  no published rent. Yield shows an explicit reason, never a blank or a zero.
  §5.12.
- **Neither source gives a floor — only a band, and they band differently.**
  HDB cuts in threes (`04 TO 06`), URA in fives (`06-10`). The storey filter
  matches by *overlap*, so "7th floor and up" keeps URA's `06-10`; containment
  would drop 540 private sales out of 2,795 because 5-floor bands never line up
  with a round minimum. This is deliberately not the size rule, where a missing
  area is excluded — a band is partial information, a null is none. Parse with
  `storeyBand()`, never by comparing the strings. §5.21.
- **A new transaction-level bound goes in `VALUE_FILTERS`, nowhere else.**
  That one list is read, reset, disabled in rent mode and wired from it. It
  replaced the same four-element literal repeated in four places — the "applied
  in one place and not another" bug this repo keeps re-shipping. §7.
- **The two HDB datasets spell three shared fields differently** — streets,
  flat types (`5-ROOM` vs `5 ROOM`) and towns (`CENTRAL` vs `CENTRAL AREA`).
  Enumerate the distinct values on both sides before joining on any field; the
  town filter is server-side, so a wrong name returns an empty 200, not an
  error. §5.13.
- **Rentals are collected after `upsert_many`, not after `collect_hdb`.** They
  read floor areas out of the database, so anything still in the in-memory
  `txns` list is invisible to them. Only a *fresh* database exposes a
  regression here. §5.14.
- **P1 balloting cannot be pulled from CI** — MOE is behind AWS WAF and serves
  GitHub's runners a bot challenge (202, `gokuProps`). Refresh it locally every
  couple of months and commit the result, like the Master Plan overlay:
  `python -m ingest.run --skip-ura --skip-hdb --skip-rentals`. The weekly job
  passes `--skip-ballot`. §5.16.
- **A balloting distance band is a cut-off, not a per-band flag.** "Balloted
  within 1km" means 1–2 km and beyond got *nothing*. §12.4.
- **Two URA "project names" are placeholders, not buildings.**
  `RESIDENTIAL APARTMENTS` (88 streets) and `LANDED HOUSING DEVELOPMENT` (778)
  each span the island, and properties are keyed by name everywhere. Keyed
  naively, one unnamed walk-up inside a watched area drags in every other
  transaction sharing the string and pins them all at one address. Use
  `ura.display_name()` for identity and `ura.is_placeholder()` before
  geocoding. §5.17.
- **The land-use overlay is not rebuilt weekly.** `web/masterplan.json` is
  committed and only regenerated with `--refresh-masterplan`; the source is
  181 MB and the plan is gazetted about every five years. §5.11 and §11.
- **The land-use overlay is only as current as the last manual rebuild.**
  It is derived from the watchlist's planning areas *and* HDB towns, but only
  when `--refresh-masterplan` is run locally — adding an area does not add it.
  It now covers eight areas (Bishan, Bukit Merah, Bukit Timah, Geylang, Marine
  Parade, Queenstown, Tampines, Toa Payoh), 33,364 parcels, 20.2 MB on disk and
  3.8 MB gzipped. Four of those eight had been sitting in the watchlist with no
  parcels under them until the rebuild caught up. §5.11 and §11.
- **"New" in the updates feed means two things, and only one is news.** A
  weekly run adds a few dozen caveats; adding a watchlist area adds that
  area's whole five-year history in one batch (Geylang: 4,635 rows, 4,226 of
  them old). They are split *per transaction* by the first_seen−txn_date gap,
  never per batch — 409 of those Geylang rows were genuinely recent sales.
  Backfill is reported as coverage, in its own words. §5.19.
- **The What's new panel IS in `refreshDetailViews()` — this reversed.** It
  used to be deliberately outside the filter system; it is now scoped by every
  filter, because the question is "what arrived, among what I'm shortlisting".
  The original objection was real, so it is answered on screen, not designed
  away: the hidden count is always printed when a filter is active, and the
  empty state says "hidden by your filters" rather than "a quiet refresh is
  normal" — those two look identical and mean opposite things. Two time axes
  meet here: the panel's range chips scope by *arrival*, the period slider by
  *transaction date*. Every `psfText()` call still passes `"sale"` explicitly,
  which matters more now, not less — `setBasis` is a filter path, so it reaches
  this panel. Size and price are skipped in rent mode, as everywhere. §13.10.
- **A fixture run must not write into `web/`.** Every export path is a flag;
  `fixture_argv` in `tests/test_rental.py` redirects all of them, and
  `test_a_fixture_run_leaves_web_alone` fails if a committed `web/*.json`
  changes during a test. Adding an export without a redirect silently replaced
  the real `updates.json` with fixture data and no test noticed. §8.
- **Never call `response.json()` — use `json_body()` from `ingest/http.py`.**
  URA sends `application/json` with no charset, so requests sets the encoding
  itself and `.json()` decodes through `.text` with `errors="replace"`. That
  destroyed the É in `VERDÉ JOO CHIAT` and `ENCHANTÉ`, and because
  `property_name` is part of the dedup key the damage outlived the fix: the
  archive had to be rewritten in place (`scripts/repair_mojibake.py`) because
  a plain re-pull would have *duplicated* those rows and reported them as new
  sales. Test doubles must expose `content`, not just `.json()`. §5.20.
- **A lease term in the hundreds is a perpetuity sentinel, not a countdown.**
  URA uses `999`, `9999` *and* `999999`. Three such rows out of 1,929 stretched
  the lease slider to 10,000 years and made the histogram emit
  `width="-0.65"`. Handled once, in `lease()`, which every lease read goes
  through — never at the call sites. §6.2.
- **Colour is validated against what is actually rendered.** For the map fills
  that means the colour composited over the basemap, not the solid hex — §6.1
  records why the obvious translucent design is not readable at any opacity.
- **Don't commit or push unless asked.** Don't add watchlist entries that
  weren't requested.

## Credentials

`.env` (gitignored, already present locally): `URA_ACCESS_KEY`, `ONEMAP_EMAIL`,
`ONEMAP_PASSWORD`. Same three exist as GitHub Actions secrets. data.gov.sg
needs none. Both URA and OneMap throttle aggressively — a 403/400 on token
minting usually means throttling, not a bad credential.
