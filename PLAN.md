# Singapore Property Tracker — build plan & handover

**Purpose of this file.** A complete record of what was built, in what order, and
*why* the non-obvious decisions were made. Read it before changing anything.

Most of it is reasoning that cannot be recovered by reading the code: API
quirks discovered the hard way, design rules being deliberately held, and bugs
that recurred because a rule was applied in one place and not another. The code
tells you *what*; this tells you *why*, and which mistakes have already been
made once.

Last updated: 2026-11-29. Live at <https://andrewchengyr.github.io/property-tracker/>

---

## 1. What this is

A personal tool tracking **transacted** (actually sold) prices for a
user-editable watchlist of Singapore properties — HDB resale flats and private
condos — accumulating history over time and rendering it on an interactive map
that works on desktop and phone.

Repo-native and free. No server, no paid services. GitHub Actions refreshes
weekly; GitHub Pages serves the map. The repo is the single source of truth.

```
config/watchlist.yaml
      │
      ▼
ingest/ ──► URA Data Service (private caveats)
        ──► data.gov.sg (HDB resale, MOE school directory, Master Plan 2025)
        ──► OneMap (geocoding, planning-area polygons)
      │
      ▼
data/transactions.db (SQLite, COMMITTED)
      │
      ▼
web/data.json + web/schools.json ──► Leaflet + Chart.js on GitHub Pages
       + web/masterplan.json        ▲
GitHub Actions (weekly cron) ───────┘
```

**Current state:** 1,929 properties, 26,103 transactions (Jan 2017 – Nov 2026),
182 primary schools, 33,364 land-use parcels across 8 planning areas, 2,678
cached geocodes. 199 tests, all offline. 83 commits (45 of them automated
refreshes).

---

## 2. Ground rules being held

These are decisions, not accidents. Changing one is fine — knowing you're
changing it is the point.

1. **The database is committed and never deleted from.** `ingest/store.py` has
   no `DELETE`. This is the whole answer to URA's rolling 5-year window (§5.1).
   Do not gitignore `data/transactions.db`, do not "clean it up", and never let
   a fresh empty one get committed over it.
2. **Every source degrades, none crashes the run.** A failed source logs, is
   collected into `errors`, and the run exits non-zero *after* still exporting
   and deploying. The site keeps serving the last good data while CI goes red.
   This has been violated twice and both times it took down unrelated sources.
3. **Dedup keys contain no derived fields.** Coordinates are filled in *after*
   a row is first stored; keying on them broke idempotency (§5.3).
4. **Colour follows the entity, never its rank.** A filter or a removal must
   not repaint the survivors.
5. **Facet counts skip their own filter.** A model chip's count and the lease
   histogram each ignore the filter they drive — otherwise selecting a value
   zeroes every other option and there is nothing left to navigate by.
   `passesProperty(p, skip)` in `web/app.js` is the single implementation.
6. **Validate colour, don't eyeball it — and validate what is actually
   rendered.** Every palette here was run through the `dataviz` skill's
   `scripts/validate_palette.js`. Three were rejected on measurement (§6). For
   translucent marks that means grading the *composited* colour against the
   surface behind it, not the solid hex: doing that is what killed the pale
   land-use wash the overlay was first designed around (§6.1).
7. **Verify against reality, not just against the code.** Several bugs looked
   fine in code review and were caught only by checking output against known
   ground truth (§5.2, §5.6) or by looking at the rendered map (§5.11).

---

## 3. Milestones, in order

Spec milestones M1–M6 came from the original brief
(`~/Downloads/property-tracker-spec.md`); everything after M6 was requested
conversationally.

| # | Milestone | Commit | Notes |
|---|---|---|---|
| M1 | Scaffold | `49c5de8` | Repo layout, watchlist, `.env.example` |
| M2 | Ingestion offline | `49c5de8` | URA + HDB clients, SQLite store, 36 tests against fixtures |
| M3 | Live pull | — | Real credentials; exposed §5.1–5.3 |
| M4 | Frontend map | `49c5de8` | Leaflet + Chart.js, psf colouring, time slider |
| M5 | Pages deploy | `d7b0368` | Live URL |
| M6 | Weekly cron | `acdabc8` | Plus fail-loudly hardening |
| — | Watchlist growth | `0b71608`→`aef01e1` | Toa Payoh, then Bishan, HDB + private |
| — | Model filter | `c4622bb`, `d41d1d6` | Chips built from data; counts made live |
| — | Schools + P1 rings | `32e01ef` | 179 MOE primary schools, 1 km / 2 km bands |
| — | Period presets | `4f7d153` | YTD…10Y, anchored to newest data month |
| — | Planning-area selection | `98a1f6a` | "All condos in Toa Payoh and Bishan" |
| — | Compare | `d205cb0`→`24301a1` | 3-way side-by-side, growth mode, CAGR tooltips |
| — | Lease histogram | `7d07795` | Distribution above the lease slider |
| — | Master Plan overlay | — | MP2025 land use, clipped to the watched areas; §5.11, §6, §11 |
| — | Rental yield | — | New `ingest/rental.py` + `rentals` table; §5.12, §12.1 |
| — | Price phase | — | Momentum / Peaked / Cooling from a log-linear fit; §12.2 |
| — | Compare Schools | — | Multi-school catchment intersection; §12.3 |
| — | Central Region HDB | — | 7 towns added; exposed §5.13 and §5.14 |
| — | P1 balloting | — | MOE vacancies/balloting per school; §5.15, §5.16, §12.4 |
| — | Sale / Rent basis | `6602fb4` | Toggle switching the basis of every number; §13 |
| — | Tampines executives | — | EM + EA, 159 blocks / 1,692 txns; first `Premium Maisonette` |
| — | Geylang condos | — | Asked for as "Paya Lebar"; 260 projects, D13/14/15; exposed §5.17 |
| — | Overlay caught up | — | Rebuilt to the watchlist's 8 areas, 8,695 → 33,364 parcels; §11 |
| — | What's new feed | — | `updates.json` + panel; new sales vs backfill; §5.19, §13.10 |
| — | Feed scoped by filters | — | Reverses §13.10; hidden count + empty state state the cause |
| — | Encoding repair | — | `ingest/http.py`; archive rewritten in place; §5.20 |
| — | Lease scale fixed | — | Perpetuity sentinels off the countdown; §6.2 |
| — | Storey filter | — | Floor bounds over banded data; overlap rule; §5.21 |

---

## 4. Architecture

### 4.1 Ingestion (`ingest/`)

| Module | Responsibility |
|---|---|
| `run.py` | Entrypoint. Watchlist loading, source orchestration, error collection |
| `models.py` | `Transaction` dataclass, dedup key, tenure parsing (`lease_facts`) |
| `ura.py` | URA Data Service: daily token (cached), 4 batches, name matching |
| `hdb.py` | data.gov.sg HDB resale, street-abbreviation canonicalisation |
| `schools.py` | MOE school directory, filtered to PRIMARY |
| `planning.py` | OneMap planning-area polygons + point-in-polygon |
| `geocode.py` | OneMap token/search, SVY21→WGS84, cache-first `Geocoder` |
| `datagov.py` | Shared retrying client for **both** data.gov.sg callers |
| `http.py` | One JSON decoder for every source: UTF-8, CP1252 per bad byte (§5.20) |
| `masterplan.py` | URA Master Plan 2025 land use: download, clip, bucket, shrink |
| `store.py` | SQLite schema, migrations, idempotent upsert, JSON/CSV export |

**Run it:**

```bash
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
.venv/bin/python -m ingest.run --from-fixtures   # offline, no keys
.venv/bin/python -m ingest.run                   # live
```

Flags: `--skip-ura`, `--skip-hdb`, `--skip-schools`, `--refresh-masterplan`,
`--from-fixtures`, `--no-csv`, `-v`.

**Credentials** (`.env`, gitignored; also GitHub Actions secrets):
`URA_ACCESS_KEY`, `ONEMAP_EMAIL`, `ONEMAP_PASSWORD`. data.gov.sg needs none.
Audited: no secret has ever been committed. The OneMap *email* does appear as
the git author address, which is normal but worth knowing.

### 4.2 Frontend (`web/`)

Buildless — `index.html`, `app.js`, `style.css`, CDN Leaflet + Chart.js.

**Bump `?v=N` on both asset links whenever `app.js` or `style.css` changes.**
Currently `v=41`. Without it a browser or CDN edge serves a stale script
against fresh markup, which fails confusingly rather than cleanly — this cost
real debugging time twice.

Encoding: marker **colour** = median psf (sequential, fixed scale); marker
**shape** = source (circle private, square HDB). Two channels, two jobs, so
filtering changes a marker's value without changing what its shape means.

### 4.3 CI (`.github/workflows/refresh.yml`)

Weekly `0 20 * * 0` (Mon 04:00 SGT) + `workflow_dispatch`. Pulls, commits the
db and exports, publishes `web/` as a Pages artifact (Pages can only serve `/`
or `/docs` from a branch, hence the artifact). The ingest step is
`continue-on-error` so the site deploys from last-good data, and a final step
fails the run if a source errored.

**The bot commits every week even when nothing changed** — `data.json` carries
a `generated_at` timestamp. So `git pull` before local work.

---

## 5. Discovered API behaviour — read before touching ingestion

Every item here was found by checking real output. None is in the spec.

### 5.1 URA serves a rolling 5-year window
Documented behaviour, not a bug. Private transactions start ~5 years before
today and that boundary slides forward weekly. URA advises keeping only 5 years
because older caveats get **revised or voided**.

The committed database is the mitigation: it already holds July-2021 rows that
URA no longer serves. Consequence to accept: we cannot distinguish "aged out"
from "voided", so deep history is "best known at the time", not audited.
Test: `test_rows_survive_falling_out_of_uras_5_year_window`.

### 5.2 URA returns **no** `x`/`y` coordinates
The spec says caveats carry SVY21 coordinates; the live feed carries none, so
every private project is geocoded through OneMap like HDB. **OneMap credentials
are therefore required for private property too.** The SVY21→WGS84 conversion
is still wired up for if they return.

### 5.3 Dedup keys must exclude coordinates
Because of 5.2, coordinates arrive *after* the first store. Keying on them made
every second run re-insert instead of update (+131 duplicate rows). Identity is
the transaction. Test: `test_rows_that_gain_coordinates_later_do_not_duplicate`.

### 5.4 The HDB dataset abbreviates street names
`LOR 1A TOA PAYOH`, not `LORONG 1A TOA PAYOH`. A watchlist entry with the full
word matched **zero** records, silently. `STREET_ABBREV` in `hdb.py`
canonicalises both sides. Add missing abbreviations there.

### 5.5 "Executive maisonette" is not a flat type
`flat_type` is `EXECUTIVE`; maisonette vs apartment lives in `flat_model`.
Querying `EXECUTIVE MAISONETTE` returns zero rows.

### 5.6 Substring matching is wrong for area-selected names
Planning-area selection yields exact API names. Matching them as substrings
pulled **THE ORIENT** (Pasir Panjang) in behind **THE ORIE** (Lorong 1 Toa
Payoh) — a project from the other side of the island. `ura.normalize()` takes
`exact_names` separately from substring `wanted_projects`; hand-typed watchlist
entries still match loosely so `"trevis"` finds Trevista.

### 5.7 One block can hold several flat types *and* models
8 Joo Seng Rd has 5 ROOM and EXECUTIVE; 236 Lor 1 Toa Payoh and 254 Kim Keat
Ave each hold executive maisonettes *and* apartments (~166 vs ~142 sqm).
Export groups on **name + type + model**; grouping on name alone produced one
marker with a blended psf under whichever label sorted last.

### 5.8 Both external APIs throttle aggressively
- **URA token minting** → 403 on rapid re-mints. Retries with backoff; the
  daily token is cached to `.ura_token.json`.
- **URA token expiry is reported as HTTP 200** with the failure in the body
  (`"Token is valid for one day only…"`). A status-code check alone silently
  loses all four batches. Minting also invalidates the previous token, so a
  cached token dies whenever CI mints with the same key.
- **data.gov.sg** → 429 when a watchlist makes several calls in a row.
  `datagov.py` is shared by the HDB *and* schools clients precisely because
  hardening one and not the other broke a scheduled run.
- **OneMap token minting** → 400/429 under load. Retries; and a failure must
  never propagate (it once crashed the whole run including HDB).

### 5.9 HDB towns and URA planning areas are administrative, not geographic
`TOA PAYOH` includes Potong Pasir, Bidadari, Joo Seng and Kim Keat. `BISHAN`
includes Marymount, Sin Ming, Shunfu and Upper Thomson. Postal districts are
wider still (D12 = Balestier + Toa Payoh + Serangoon), which is why
planning-area selection uses **point-in-polygon**, with `districts` only as a
pre-filter to bound how many projects need geocoding.

### 5.10 35 of 67 private projects are Freehold
Correctly parsed, not a parser failure. They have no years remaining, so they
cannot sit on the lease histogram's axis and are counted beside it
(`+35 freehold`). They pass *any* lease minimum, so the further right that
slider goes, the higher the freehold share of what remains.

---

### 5.11 The Master Plan is a *plan*, and one parcel can be 8 km wide

Four things about `d_a8c3546b26712e35021f3a681d0353ae`, all found by looking at
real output:

- **No `Description` HTML blob.** Many data.gov.sg geo layers bury their
  attributes in an HTML table inside a `Description` property. This one does
  not: `LU_DESC` and `GPR` are flat properties, and coordinates are already
  WGS84, so no SVY21 conversion is needed. Ten properties per parcel arrive;
  three survive the export.
- **`GPR` is not always a number.** Island-wide it is `LND` (landed housing,
  59,055), `EVA` (subject to evaluation, 12,891), `SDP` (subject to detailed
  planning, 329), null (7,946), or a ratio from 0.6 to 25.0. `GPR_CODES` in
  `masterplan.py` expands the three codes so the meaning travels with the data
  rather than living in the frontend.
- **A "parcel" can be the whole Central Catchment.** This is the one that bit.
  Clipping was first written as "keep the parcel if *any* vertex falls inside
  the planning area", reasoning that a parcel straddling the boundary should
  stay rather than fray the overlay's edge. That is right for the ~230 m²
  median parcel and catastrophic for the outlier: the catchment is a **single**
  OPEN SPACE polygon **8.1 km across**, it touches Bishan, and so the whole of
  it — Bukit Panjang to Thomson — was painted onto a map that claims to cover
  two planning areas. Parcels are now assigned by a **representative point**
  (largest ring's centroid, pulled back onto the ring when the shape is concave
  enough to expel it), so each parcel belongs to exactly one area. Cost: a
  parcel whose centre is just outside but which pokes in is dropped, leaving at
  most a lot's width of gap at the boundary. Invisible, and unlike the other
  error it cannot put a different part of the island on the map.
  Tests: `test_a_parcel_that_merely_touches_the_area_is_not_dragged_in`,
  `test_representative_point_stays_on_a_concave_parcel`.
- **Verified against known ground truth** before any of it was drawn: Trevista
  sits on RESIDENTIAL GPR 4.2, Sky Vue and Sky Habitat on 4.9, and the watched
  HDB blocks on 2.8–3.0. Plausible for high-rise-near-MRT and for HDB
  respectively, which is what made the rest of the numbers trustworthy.

Scale: 181 MB and 113,394 parcels island-wide → **33,364 parcels, 20.2 MB, 3.8
MB gzipped** clipped to the watchlist's eight planning areas, with coordinates
at 6 decimal places (~0.11 m) and the unused properties dropped. Toa Payoh +
Bishan alone were 6,361 parcels / 623 KB gzipped; Toa Payoh + Bishan + Tampines
were 8,695 / 1.13 MB. Each further planning area costs roughly another 500 KB
gzipped, on a layer that is only fetched when someone opens it.

**The jump from three areas to eight was a correction, not a decision.** The
overlay is derived from the watchlist (§11), but it is only rebuilt when asked
— so every HDB town added between one `--refresh-masterplan` and the next sat
on blank ground. Bukit Merah, Bukit Timah, Marine Parade and Queenstown had
been in the watchlist for some time; the rebuild that added Geylang simply
brought the file level with the config. If the gzipped size becomes a problem
the lever is coordinate precision (5 dp ≈ 1.1 m would cut roughly a sixth), not
dropping areas, which would put the file back out of step with the watchlist.

**Refreshing is opt-in (`--refresh-masterplan`), not weekly.** MP2025 was
gazetted 1 Dec 2025 and the previous edition ran from 2019 — a roughly
five-yearly cycle. A weekly rebuild would spend the 181 MB download *and*
commit a 3.3 MB diff to reproduce a file that hadn't changed. The run does
build it automatically when the export is missing, so a fresh clone doesn't
need to know the flag.

### 5.12 The HDB rental dataset spells flat types differently

`Renting Out of Flats` (`d_c9f57187485a850908655db0e8cfe651`) writes
**`5-ROOM`** with a hyphen; the resale dataset writes **`5 ROOM`** with a
space. Joining the two on the raw string matches **zero** rows and reports no
error — the same failure mode as the street abbreviations in §5.4, found the
same way (checking a known block's output, not reading the code).
`rental.canonical_flat_type` normalises it, and a test asserts the fixture
still *contains* the hyphen form so the guard can't quietly become a no-op.

**Coverage is partial by design, in both sources.**

- URA `PMI_Resi_Rental_Median` publishes a project's median only where enough
  contracts closed that quarter: **39 of our 67 private projects** are covered.
  It runs 2023Q3–2026Q2 — **three years, quarterly**, not the five the sale
  caveats span.
- HDB covers **683 of 839** blocks, monthly, from 2021-01.

So ~20% of the map has no yield and never will. The panel says which of the
two reasons applies rather than showing a blank or a zero.

**URA's `median` is already psf per month.** No area conversion is applied to
it, and a test pins the plausible range so nobody later "fixes" it by dividing
by a floor area. HDB publishes rent *per unit* with no area at all, so its psf
is derived from the block's own median resale floor area — approximate within
a flat type, and the only way HDB yields exist at all.

### 5.13 The two HDB datasets disagree on names — assume nothing, enumerate

Resale and "Renting Out of Flats" describe the same flats and spell three
fields differently. Each one was found the same way: a join returned nothing,
silently, and only a coverage number that looked wrong gave it away.

| Field | Resale | Rental | Handled in |
|---|---|---|---|
| Street | `LORONG 1A TOA PAYOH` | (same abbreviations) | `hdb.canonical_street` |
| Flat type | `5 ROOM` | `5-ROOM` | `rental.canonical_flat_type` |
| Town | `CENTRAL AREA` | `CENTRAL` | `rental.canonical_town` |

The town one is the nastiest, because the filter is applied **server-side**: a
wrong town returns an empty `200`, not an error, so Central Area simply had no
yield while every other town sat at 72-100%. `fetch_hdb` now warns on an empty
result for exactly this reason.

**The rule: before joining these datasets on any field, enumerate the distinct
values on both sides.** Both town lists were enumerated to confirm CENTRAL AREA
is the only divergence (the rental set also has TENGAH, which has no resale
stock yet); a test pins the other nine names as shared verbatim, because an
alias added on a guess would silently point a town at nothing.

### 5.14 Rentals must be collected after the upsert, not after collection

`collect_rentals` derives HDB rent-psf from floor areas read out of the
**database** (`median_areas_sqft`). Transactions live in an in-memory list
until `upsert_many` runs, so a rental step placed merely after `collect_hdb`
sees only what previous runs committed.

The failure is invisible on a populated database: every town already committed
still matches, and only towns added *since the last run* come back empty. It
surfaced when seven Central Region towns were added at once and coverage fell
from 80% to 49%. The regression test therefore runs against a **fresh
database** — the only condition that exposes it — and the two HDB fixtures had
to be made to overlap first, because they covered different blocks and so
could never have caught it offline.

### 5.15 `mainlevel_code == "PRIMARY"` misses three P1 schools

Catholic High, CHIJ St. Nicholas Girls' and Maris Stella High are through-train
schools coded **`MIXED LEVEL (P1-S4)`** in the school directory. They run the
P1 registration exercise like any other primary school and are among the most
sought-after in the country — and the exact-string filter left all three off
the map from the day the school layer was built. Found only when their names
turned up on MOE's balloting page with no counterpart on our side.

`schools.takes_p1` now matches "takes P1 students" rather than one literal
code, so a future level string that still starts at P1 is included instead of
silently dropped. 179 → 182 schools.

### 5.16 MOE publishes one P1 exercise and replaces it

The balloting page always shows the most recent exercise; there is no 2024 page
and no year parameter. Archived copies of the older pages exist but are
**shells** — the data used to be fetched client-side and no crawler kept it, so
2023 and 2024 are simply not recoverable. Same shape as URA's rolling five-year
window (§5.1) and the same answer: `p1_ballot` accumulates and is never
deleted, so each year's run adds one permanently.

The data is not an API. It is embedded in the page as a Next.js flight payload
and parsed out of the HTML, which makes it the most fragile source here — a
site rebuild breaks it.

**This source cannot be fetched from CI, and that is settled.** MOE sits behind
AWS WAF, which answers GitHub's runners with a bot challenge: HTTP 202, 2,407
bytes, `window.awsWafCookieDomainList` and `gokuProps`. The same request from a
residential connection returns the full 728 KB. Solving the challenge would
mean defeating bot detection, which is the line already drawn over
PropertyGuru in §9, so `fetch` detects the challenge, names it, and raises
`BlockedError` immediately rather than retrying something unretryable.

**So the refresh is a local step, like the Master Plan (§11):**

```bash
python -m ingest.run --skip-ura --skip-hdb --skip-rentals
```

then commit `data/transactions.db` and `web/schools.json`. The weekly job runs
with `--skip-ballot`, and the archive in the committed database keeps feeding
the schools export regardless.

**Worth doing about every two months, not annually.** All 1,074 rows of the
2025 exercise were created in January 2026 and revised into February, with
folder-level edits into April, so a single yearly pull would miss the
corrections.

**Diagnosing this took two wrong guesses, both mine.** The first blamed a
layout change (the parser raised "schoolData not found"); the second blamed a
CloudFront cache variant and added a cache-busting retry on that basis. The
retry then produced the fact that killed both theories — 2.4 KB is far too
small to be even a shell of this page. The fetch now logs status, content-type
and the head of the body on failure, which is what should have been captured
before any theory was offered. It therefore degrades like the rest: a failed pull logs
and keeps the archived years, and the export reads from the **database** rather
than from the pull so previously stored years survive a year that cannot be
fetched.

**Fourth name-matching join in this project** (after §5.13's three): MOE's
balloting page appends `(Primary)` to through-train schools and punctuates
differently from the directory (`CHIJ St. Nicholas Girls'` vs `CHIJ ST.
NICHOLAS GIRLS'`). Normalising handles all but one; `St Andrew's Junior School`
vs `ST ANDREW'S SCHOOL (JUNIOR)` needs an explicit alias. Both lists were
enumerated to establish that, per the rule in §5.13.

Three schools on our map have no balloting data at all — Damai, Kranji and
Townsville, which are not taking a P1 intake. They say so rather than showing
an empty table.

### 5.17 URA does not always name a project, and the placeholders span the island

Two strings in the URA feed are not project names. They are placeholders
meaning "an unnamed building of this kind":

| placeholder | streets | districts | txns |
| --- | --- | --- | --- |
| `LANDED HOUSING DEVELOPMENT` | 778 | 23 | 5,103 |
| `RESIDENTIAL APARTMENTS` | 88 | 15 | 268 |

**Every other name in the feed maps to exactly one street.** That was worth
enumerating before believing it, and it is the fact the fix rests on.

A property is keyed by its name everywhere downstream — selection
(`selected[name]`), geocoding (`by_name[t.property_name]`), the dedup key, the
export. So a single unnamed walk-up geocoding inside a watched planning area
pulled in **every** transaction sharing that placeholder, island-wide, and
pinned the lot at whichever street happened to be first in the group: one
marker, 263 transactions, plotted on Bristol Road in district 08, kilometres
from most of its own sales.

**Toa Payoh and Bishan never exposed this.** Adding the Geylang planning area
did, immediately, because Geylang's private stock is overwhelmingly unnamed
walk-ups. `LANDED HOUSING DEVELOPMENT` has never bitten for a different reason
— `DEFAULT_PRIVATE_TYPES` excludes landed, so it is filtered out before it can
be geocoded. Neither margin is a safeguard; both are luck, which is why the
fix names both strings.

`ura.display_name()` qualifies a placeholder with its street —
`RESIDENTIAL APARTMENTS (LORONG 12 GEYLANG)` — so each building is its own
property, which is what it is. 18 of them now exist across 37 transactions
where there was one impostor across 263.

**Geocode placeholders by street alone** (`ura.is_placeholder`). OneMap has no
entry for "RESIDENTIAL APARTMENTS" and never will, and `Geocoder` does not
cache a failure, so leaving the name in the ladder costs two throttled lookups
per street on *every* run, for ever. Both ladders — the one in
`collect_private` and the backfill in `geocode_missing` — skip straight to the
street.

**Changing an identity means rebuilding the database, not just renaming.**
`export_json` reads `SELECT * FROM transactions`, so the 263 rows under the old
name would have survived every future run; `store.py` has no `DELETE`, by
design (§2). The transactions table was restored from git and the run repeated.
The `geo` table was carried across first — it is a pure cache, costs hundreds of
throttled lookups to rebuild, and nothing in it is a source of truth.

### 5.18 Area selection and map plotting geocode independently, and can disagree

`collect_private` decides whether a project is inside an area by geocoding it;
`geocode_missing` later decides where to *draw* it by geocoding it again. They
run the same ladder but not necessarily to the same rung, because a throttled
call makes the first rung return nothing and the second ladder may get a
different answer once the cache has filled.

Observed once, with `TEMBELING CENTRE`: selection fell through to
`TEMBELING ROAD` (inside Geylang) and selected it; plotting later resolved the
bare name to a point in **Marine Parade** and drew it there — a property on the
map outside every watched area. It is self-correcting, since the bare name is
now cached and the next selection reads it from the first rung and excludes the
project. One property, transient, and left alone deliberately: the real fix is
for selection to hand its coordinate to plotting rather than have plotting
re-derive it, which is a larger change than the symptom warrants. Worth knowing
before anyone treats "every URA property is inside a watched area" as an
invariant — it is only *nearly* true.

---

### 5.19 "New" means two different things, and only one of them is news

`first_seen` has been on every row since the beginning, but it answers "when
did the tracker notice this", not "when did this happen". Those come apart
badly:

| refresh | rows | median lag (first_seen − txn_date) | what it was |
|---|---|---|---|
| 2026-11-23 | 62 | 22 days | an ordinary week |
| 2026-11-16 | 80 | 15 days | an ordinary week |
| 2026-11-08 | 839 | 38 days | **Thomson Reserve launched** — 822 units in one month |
| 2026-11-05 | 1,701 | 1,861 days | Tampines executives joined the watchlist |
| 2026-11-28 | 4,635 | 941 days | Geylang joined the watchlist |

An ordinary weekly run brings in a few dozen caveats lagging 10–30 days. A
watchlist addition brings in that area's **entire five-year history** in one
batch. A feed that called the Geylang refresh "4,635 new transactions" would
not merely be imprecise, it would read as a market event — the largest one in
the archive, invented by a config change.

**They are separated per transaction, not per batch.** Of those 4,635 Geylang
rows, 409 were sales from the previous six months: real news that happened to
arrive inside a backfill. Classifying by batch would have thrown them away
along with the noise. The cut-off is `FRESH_LAG_DAYS = 180`, read off the
archive rather than guessed — ordinary runs have never exceeded ~175 days, the
two backfills sat at 941 and 1,861, so nothing lives near the boundary.

The launch row is the other half of the lesson. 822 of 839 rows in one refresh
were a single project, so the feed groups by property; ungrouped, Thomson
Reserve would have pushed every other sale that week off the screen.

Backfill is still reported, as backfill: counted separately, attributed to the
area that gained coverage, and worded as new *coverage*. Attribution is kept
per source because the panel has its own type filter — without it, the note
offered "D14, D15" as the explanation to a reader who had HDB selected.

`vs_median` is the column that makes a psf mean something: the sale against
that property's own median over the 180 days *before* it. Withheld below three
prior sales rather than printed weak, the same rule yield follows (§12.1).
Only sales strictly earlier count — URA dates everything to the first of the
month, so including the same month would compare a batch of launch units
against themselves.

### 5.20 `Response.json()` destroys characters, and the damage is permanent

URA serves `Content-Type: application/json` **with no charset**, so `requests`
sets `Response.encoding` to utf-8 by itself. That one detail does the damage:
`Response.json()` only runs its own UTF-8 detection when `encoding` is
*unset*, so with it set the body is decoded through `Response.text`, which
uses `errors="replace"`.

The feed is almost entirely ASCII, but not quite. Two projects carry a bare
CP1252 byte, `0xC9` for `É`:

| batch | offset | bytes as served | what arrived |
|---|---|---|---|
| 3 | 8,727,435 | `VERD\xc9 JOO CHIAT` | `VERD\ufffd JOO CHIAT` |
| 2 | 3,223,568 | `ENCHANT\xc9` | `ENCHANT\ufffd` |

Only `VERDÉ JOO CHIAT` is watchlisted, so 11 rows were affected here. The name
was wrong on screen and, worse, unfindable: searching for it matched nothing.

**The fix is a decoder, not a patch at the call site.** `ingest/http.py`
decodes strictly as UTF-8 and falls back to CP1252 *for the rejected bytes
only*. Both obvious alternatives are wrong: decoding the whole body as CP1252
mojibakes any genuine multi-byte UTF-8, and `errors="replace"` is what caused
this. Every source goes through it, not just URA — the header behaviour is the
same for all of them.

**Why it could not be fixed by re-running the ingest.** `property_name` is
part of `Transaction.dedup_key` (§5.3), so a corrected name hashes to a
*different* key: a re-run would have inserted 11 repaired rows *alongside* the
11 mangled ones, and because `first_seen` would be today, reported them as 11
new sales in the updates feed (§5.19). The archive had to be rewritten in
place instead — `scripts/repair_mojibake.py`, which rewrites `property_name`
and `dedup_key` together, leaves `first_seen` alone, and refuses to run unless
it can first reproduce every stored key exactly from the row's own columns.
Corrected spellings come from the raw bytes of a live pull, never a guess. It
is idempotent and does no DELETE, in keeping with `ingest/store.py`.

**Order matters: the repair must land before the next live pull**, or that
pull creates the duplicates the repair exists to prevent. Verified against the
saved raw batch: all 11 keys now match rows already in the archive, so the
next run updates them in place.

Two consequences worth knowing:

- **Test doubles must carry bytes.** The fakes answered `.json()` only, so
  they would have passed while production mangled every non-ASCII character.
  They now expose `content`, the same argument `tests/test_ballot.py` already
  made for status and headers.
- **Search had to become accent-insensitive.** This put real diacritics into
  the data for the first time; `verde` typed on an ordinary keyboard would
  otherwise miss `VERDÉ JOO CHIAT`. Both sides are NFD-folded, which covers
  whatever URA sends next rather than just this one.

### 5.21 Neither source publishes a floor — and the two band differently

Nothing in either dataset says what storey a unit is on. Both publish a *band*,
and §5.13's lesson repeats almost exactly: the two spell it differently **and
cut it at different widths**.

| Source | Spelling | Band width | Distinct values | Range |
|---|---|---|---|---|
| HDB | `04 TO 06` | 3 floors | 17 | 1–51 |
| URA | `06-10` | 5 floors | 8 | 1–40 |

25 distinct strings across 26,167 transactions, every row populated, none
missing. A filter that compared the strings would have worked on one source and
silently ignored the other, so `storeyBand()` parses both to `[lo, hi]` once and
every read goes through it — the same single-chokepoint rule `lease()` follows
(§6.2).

**The band is matched by overlap, not containment, and that is a decision.**
Ask for the 7th floor and up:

| Rule | Transactions kept (1Y) | What it does to URA's `06-10` |
|---|---|---|
| Overlap | 2,795 | kept |
| Containment | 2,255 | dropped — all 540 of them |

Containment loses 19% of the result, and every lost row is private: 5-floor
bands almost never line up with a round minimum, so the honest-looking strict
rule silently deletes a whole band of mostly-qualifying sales. Overlap keeps
them and overstates by at most four floors.

This is deliberately *not* the rule the size bound uses, where a row with no
area is excluded rather than passed. The two cases are not alike: a missing
area is **no** information, a band is **partial** information. The exact band
stays printed in the panel and the transaction tables, so the coarse filter
never costs you the underlying fact — the same contract `MODEL_GROUPS` signs
(§7). A row with no band at all would be excluded like a missing area; nothing
in either dataset hits that today, but rent points do, which is why the control
is disabled in rent mode rather than quietly dropping every rent figure (§13.7).

---

## 6. Colour decisions (all measured)

Run from the `dataviz` skill directory:
`node scripts/validate_palette.js "<hex,hex>" --mode light|dark [--pairs all]`

| Use | Colours | Why |
|---|---|---|
| psf ramp | blue 5-step, `#86b6ef`→`#104281` | Sequential, one hue, light→dark. Passes both modes |
| Schools | orange `#eb6834` / `#d95926` | **Violet was rejected**: ΔE 1.9 vs mid-blue under protanopia, 9.0 even with normal vision — school pins read as expensive properties. Orange is warm/cool opposite, worst pair ΔE 23.1 |
| Compare series | blue / orange / aqua (slots 1-3) | **Blue/aqua/magenta was rejected**: ΔE 1.6 dark mode. These pass all-pairs both modes (9.2 light / 9.4 dark) |
| Land use | 6 buckets, own hues (§6.1) | Validated all-pairs against the **basemap**, not the page: CVD ΔE 11.0 light / 9.4 dark, normal-vision 19.0 / 17.6 |

Compare slot 2 shares orange with the school layer — which is why compared
markers also carry a **slot number**, so identity never rests on colour alone.

### 6.1 Land use: what the measurement forced

The land-use overlay is the one place where running the validator didn't just
pick between candidate palettes — it **changed the design twice**. Worth
recording, because both conclusions are counter-intuitive and neither is
recoverable from the CSS.

**A map is an all-pairs form.** Any two land uses can abut, so the palette has
to clear the gates on *every* pair, not just adjacent ones. The `dataviz`
skill's own palette certifies only its **first three slots** under `--pairs
all`. Six categories were needed, so the palette had to be purpose-built. An
exhaustive sweep of equally-spaced hue wheels said four was the ceiling (N=5
fell to normal-vision ΔE 13.9, under the hard floor of 15) — but that was an
artefact of forcing one lightness for all slots. With lightness free per slot,
six clears comfortably. Both facts are worth keeping: *equal spacing is the
binding constraint, not the count.*

**Translucent fills are not a readable encoding, and this is measurable.** The
obvious design — pale washes so the basemap shows through — was killed by
grading the *composited* colours (`α·fill + (1−α)·basemap`) rather than the
solid hex, which is what a reader actually sees:

| α | worst all-pairs CVD ΔE | worst normal-vision ΔE | |
|---|---|---|---|
| 1.00 | 11.0 | 19.0 | passes |
| 0.75 | 7.3 | 13.0 | fails |
| 0.60 | 5.1 | 9.7 | fails |
| 0.45 | 3.5 | 7.0 | hopeless |

Compositing over the basemap drags lightness above the band and chroma below
the floor — the validator's phrase is "reads gray", which is exactly what a
pale six-colour wash does. **No hue assignment rescues it at any opacity.** So
the six buckets are drawn near-opaque (0.82).

**Which is why residential is the ground, not a seventh colour.** Near-opaque
fills over 100% of the map would bury the streets. Residential is 82% of
parcels here *and* is what the whole map is about, so it is drawn as a quiet
neutral tint at 0.34 (`--lu-homes`) — deliberately outside the categorical set,
because it is a surface, not a category, and the chroma floor does not apply to
it. The six buckets are the *exceptions*: what is near your flat that isn't
housing. The basemap stays readable across the residential majority, which is
most of the map. This is the rare case where the accessibility constraint and
the editorial one pointed the same way.

**Hues sit in the arcs the map hadn't already spent.** The psf ramp owns blue
(OKLCH h≈253–257) and the school pins own orange (h≈41); both bands are
excluded, so a parcel can never be mistaken for a price or a school. What was
left went to convention where it could: green for parks, purple for industry,
cyan for civic (blue being taken), red-pink for commercial.

**The contrast WARN is discharged, not dismissed.** Three light-mode fills sit
below 3:1 against the basemap. The skill's relief rule requires visible labels
or a table view — hence the labelled legend, which is load-bearing rather than
decorative, plus a hover card naming the exact `LU_DESC`. Do not delete either
without re-reading this.

**Known limit:** the dark set's worst *tritan* pair is ΔE 3.3
(`--lu-infra`↔`--lu-commerce`). The validator gates on min(protan, deutan) and
reports tritan separately; tritanopia is very rare, and the legend and hover
carry identity independently of colour. Recorded so it isn't rediscovered as a
surprise.

**Dark mode's `--lu-infra` was re-stepped after looking at it.** The first
passing dark olive (`#6f6600`) turned the Bishan MRT depot and the PIE corridor
into a mustard mass that outshouted the parcels that matter — infrastructure is
the *most* recessive class semantically (the basemap already draws roads) and
was the loudest visually. It sits at the chroma floor now (`#7c741c`, same
hue), re-validated as a set. The validator scores separation, not dominance;
that part still needs eyes.

### 6.2 Three rows set the lease scale for all 1,929

Not a colour decision, but the same lesson: the thing on screen is produced by
arithmetic over the data, and a handful of outliers can make that arithmetic
produce nonsense.

The lease slider's ceiling is the longest lease present — deliberately, so the
top of the track isn't dead travel. URA records perpetuity as a **sentinel
term**, and uses more than one: `999`, `9999` and `999999 yrs lease commencing
from …` all appear live. Three properties out of 1,929 carry them, and they:

- stretched the slider to **10,000 years**, leaving 99% of the track dead —
  the precise opposite of what capping it was for; and
- made the histogram **2,000 bands** wide. It divides 100 units of viewBox
  across the bands and subtracts a 0.7 gutter, so every bar came out
  `width="-0.65"` and the console filled with
  `<rect> attribute width: A negative value is not valid`.

**Fixed in `lease()`, the one function every lease read goes through** — six
call sites, so fixing it at the point of use would have been five chances to
miss one. A term of `PERPETUAL_YEARS` (900) or more returns `yearsLeft: null`,
which the rest of the app already knows how to handle: it is exactly how
freehold behaves, passing any minimum and sitting off the scale. The scale is
back to 100 years / 20 bands / `width="4.3"`.

The term itself is not lost — `tenure_label` still reports `9999-year
leasehold` verbatim in the property panel, the same way an unparseable tenure
is surfaced as-is rather than guessed at.

Two smaller things came out of it:

- The regex was **silently truncating**. Unanchored, `\d{2,4}` matched the
  last four digits of `999999` and reported a 9999-year term — a wrong number
  plausible enough to survive review. It is now pinned with a lookbehind and
  widened to six digits: the whole number is read, or none of it.
- The bar gutter is **clamped** (`min(0.7, w/4)`). The perpetuity fix removes
  the known cause, but an attribute that throws in the console is not worth
  leaving one datum away from.

The off-scale chip still reads `+N freehold` for brevity; its tooltip names
all three kinds that land there — freehold, a lease measured in centuries, and
a tenure the source never states.

---

## 7. Frontend behaviour worth not breaking

- **Filters.** Type, model and lease are *property*-level; period, size, price
  and storey are *transaction*-level (a property vanishes only when none of its
  transactions qualify). Empty means unbounded — `0` is a real bound, so
  `Number(v) || null` would be wrong. Storey is matched against a *band*, by
  overlap; §5.21 explains why, and the control says so on screen.
- **The transaction-level bounds live in one list, `VALUE_FILTERS`.** Three
  loops and a fourth hand-written assignment used to repeat the same
  four-element literal — read them, reset them, disable them in rent mode, wire
  their listeners. Adding storey meant touching all four, and a missed one
  gives a filter that cannot be reset, or is never read, or stays live in rent
  mode where its field does not exist. That is this codebase's signature bug
  (§5, §7, §12.3 all record a version of it), so the list is now the single
  place a bound is declared.
- **The map opens on 1Y (`DEFAULT_PERIOD`), and Reset returns there**, not to
  the full range — "reset" means "as I found it". `defaultStartIdx()` falls
  back to the full range when the history is shorter than the preset, so a
  young dataset never opens on nothing. Consequence to keep in mind: the
  filter badge reads `1` on load, because the period genuinely is narrowing
  the view. That is why `syncFilterBadge()` is also called from `boot` — with
  the old full-range default the badge was written only on the first
  interaction, which was invisible then and would now leave an empty badge
  sitting over a filtered map until something was touched.
- **Model chips group several raw models** (`MODEL_GROUPS` in `app.js`):
  Improved / Model A / Standard → **HDB**, Maisonette / Model A-Maisonette →
  **Maisonette**. Eleven chips became seven. The grouping lives entirely in
  `modelOf()`, so the chips, the facet counts and the filter all read it and
  cannot disagree — *and detail views deliberately do not*. The panel, compare
  columns and search list show `prop.model` raw, the same split the land-use
  layer uses between its six buckets and the exact `LU_DESC` on hover: group
  to make the control usable, never to hide the fact. Note the **HDB** model
  chip and the **HDB** source chip mean different things — DBSS, maisonettes
  and adjoined flats are HDB too and keep their own chips.
- **There is no Play button.** It swept a fixed window forward through time.
  Removed on request for header space, along with all of its machinery — if it
  ever comes back, note that `applyPreset` and `resetView` used to call
  `stopPlay()` first so an explicit choice wouldn't fight the timer.
- **The Sale / Rent chip group switches the basis of every number** — markers,
  legend, charts, panel, compare, facet counts. It sits beside Type because it
  is a mode, not a layer. Gross yield and the price phase deliberately stay
  sale-based in both modes; reading yield from the active basis divides rent by
  rent and reports 1200%. §13.
- **`refreshDetailViews()`** is called by *all three* filter paths
  (`applyFilters`, `setSource` and `setBasis`; Reset ends in `setSource`).
  Reset left a stale detail view **twice** because one path refreshed the
  drawer and forgot the panel. Add new detail views there, not to one caller.
- **Compare**: number follows *position* (leftmost is #1), colour follows the
  *property* (stable until removed). Reorder by drag or ‹ › buttons.
- **Growth mode** rebases each line to its own first month in the selected
  period. Points under a year from the base show no annual rate — annualising
  four months extrapolates it to a year it hasn't lived through. `growthAt()`
  is shared with the headline figure so the last point equals it by
  construction.
- **`[hidden] { display: none !important }`** is deliberate: any author rule
  setting `display` silently beats the UA sheet's `[hidden]`, which left a
  hidden legend entry and a hidden button visible.
- **Map fit** waits for the map container's height to be stable across two
  frames. Fitting against a transient height (data.json resolves before the
  CDN stylesheet) lands a zoom level or two too far out.
- **The land-use layer is canvas-rendered and lazily fetched.** 6,361 polygons
  as SVG DOM nodes stalls the map on a phone, so it uses `L.canvas()`; and at
  623 KB gzipped it is fetched on first toggle, not at boot, with a cheap
  `HEAD` at boot only to decide whether the button is worth showing. It is
  rebuilt (not restyled) on a dark-mode change, because the colours are baked
  into the canvas at draw time.
- **Layer order is landparcels → P1 rings → school pins → property markers.**
  Within the overlay pane Leaflet stacks by insertion order, so the layer
  groups are created in that order in `initMap`. The properties are the
  subject; everything else is context.
- **The hover card has one positioning implementation** (`placeHoverCard`),
  shared by property markers and land parcels. It takes a container point
  rather than a marker precisely so the second caller couldn't fork it — the
  flip-and-clamp behaviour at the stage edges is the part nobody tests by hand.
- **Buttons are `white-space: nowrap`, and the action row scrolls on mobile.**
  "Land use" wrapped to two lines on a phone and made one button taller than
  the row; six actions then overflowed the viewport with no way to reach Reset.
  Same answer the model chips already use: one scrolling row, not a wrap.

---

## 8. Testing

`.venv/bin/python -m pytest tests/ -q` — **199 tests, ~0.8s, all offline.**
No test touches the network; fixtures live in `tests/fixtures/`.

**A fixture run must not write into `web/`.** Every output path is a flag, and
`tests/test_rental.py::fixture_argv` redirects all of them into `tmp_path`;
`test_a_fixture_run_leaves_web_alone` fails if any committed `web/*.json`
changes during a run. This is not hypothetical — adding `export_updates`
without a redirect replaced the real `web/updates.json` with 207 rows of
fixture data, and nothing failed. The symptom was a wrong number in the
browser, which is the worst kind of failure to rely on noticing.

Fixture values are **synthetic** but field names and shapes mirror the real
APIs exactly, and each file deliberately contains records the filters should
*reject*. See `tests/fixtures/README.md`.

**A test double must carry what production reads.** The response fakes
answered `.json()` and nothing else, so when the decoder moved to reading
`response.content` (§5.20) they would have gone on passing while every
non-ASCII character in the real feed was destroyed. They expose `content`
now. `tests/test_ballot.py` had already made this argument for status and
headers — "a double that omits them hides a real AttributeError behind a
passing test" — and it generalises.

Regression tests exist for every §5 item that bit once. Keep it that way.

---

## 9. Open items

**Answered but not built:**

- **PropertyGuru asking prices — not for this dashboard.** Behind a Cloudflare
  managed challenge (even `/robots.txt` returns a JS challenge; listing pages
  403). Getting past it means defeating bot detection, which is off the table.
  Separately, the repo and site are **public**, so redistributing their listing
  data is a bigger problem than personal use. A `propertyguru-daily-tracker`
  skill exists for personal, browser-driven, local tracking — keep it out of
  `ingest/`. Also note asking ≠ transacted: listings are aspirational, stale
  and duplicated across agents, and would corrupt every median and CAGR if
  blended in. Legitimate route at scale is a commercial data licence.

**Deliberately left out of the land-use overlay** (see §11 for why each):
GPR as its own visual encoding, parcel-level geometry clipping at the area
boundary, and any link between a property and the parcel it stands on.

**Available, not requested:**

- **HDB history back to 1990.** Four older free datasets, ~746k records, same
  fields: `d_ebc5ab87086db484f88045b47411ebc5` (1990-1999),
  `d_43f493c6c50d54243cc1eab0df142d6a` (2000-Feb 2012),
  `d_2d5ff9ea31397b66239f245f57751537` (Mar 2012-Dec 2014),
  `d_ea9ed51da2787afaf8e51f827c304208` (Jan 2015-Dec 2016). Would take HDB
  from 9 years to 36. Very old rows may lack `remaining_lease`, but
  `lease_commence_date` — which the lease maths uses — is present.
- **`--forget` flag.** Removing a watchlist entry stops *new* rows arriving but
  leaves existing ones on the map, because the export reads every row. There is
  no way to genuinely remove a property short of editing the database.
- **Growth toggle on the hover card.** Only the panel and compare charts have it.
- **District → area names.** URA properties show a numeric district (`12`,
  `20`) where HDB shows a town name.

---

## 10. Working agreements

Carried over from the build; a new session should keep to them.

- Check output against reality before declaring something works — several bugs
  passed code review and failed only against ground truth.
- State bad news plainly and early: what broke, what it means, what's needed.
- Prefer fixing the *class* of bug over the instance. Reset broke twice and
  data.gov.sg throttling broke twice, both because the first fix was applied to
  one caller.
- Commit messages explain *why*, including what was rejected and on what
  measurement.
- Don't commit or push unless asked. Don't add watchlist entries the user
  didn't ask for.

---

## 11. Master Plan overlay — scope held deliberately

Four things it does not do. Each was considered and each has a reason, so a
future session can change one on purpose rather than "fix" it by accident.

- **GPR is not encoded visually.** Plot ratio is the most decision-relevant
  number in the layer, and a sequential ramp for it would be easy. It is on
  hover only, because a second visual encoding on the same polygons would have
  to compete with the land-use hue for the same channel, and because GPR is
  non-numeric for 63% of parcels island-wide (`LND`/`EVA`/`SDP`/null, §5.11) —
  a ramp with a majority "not applicable" class is a bad ramp. If it is ever
  wanted, the honest form is a *separate* mode that replaces the bucket
  colouring rather than layering on top of it.
- **Parcels are not geometrically clipped at the area boundary.** They are
  selected whole, by representative point, so the overlay's edge is the jagged
  union of parcel outlines rather than the planning-area line. True clipping
  needs polygon-polygon intersection against a concave boundary — Sutherland
  –Hodgman only handles convex clip regions, so it would mean vendoring a
  real geometry library into a repo that currently has none. The jagged edge
  is honest and costs nothing.
- **No property is linked to the parcel it stands on.** Tempting — "this flat
  sits on RESIDENTIAL, GPR 2.8" in the detail panel — and the point-in-polygon
  code to do it already exists. Held back because a property's geocode is a
  *building centroid from OneMap*, not a surveyed position: it is good to
  roughly a building's width, which is the same order as a parcel. Attributing
  a specific zoning to a specific block on that basis would present a
  coin-flip as a fact. The ground-truth spot checks in §5.11 all landed
  correctly, but spot checks on landmark condos are the easy case.
- **The overlay covers the areas the watchlist names, and no more.** Both
  sources contribute: a private entry's `planning_area` and an HDB `town`,
  which is the same administrative area under the same name (§5.9). Taking
  only the private entries was a real gap — adding Tampines 5-room flats put
  494 properties on the map with no parcels beneath them and nothing in the
  log to explain it. A watchlist of individually-named projects and no area at
  all still gets no overlay, and logs why; falling back to the whole island
  would ship 181 MB to draw context around five buildings. An HDB town that is
  not itself a planning area (`KALLANG/WHAMPOA`, `CENTRAL AREA` — each
  straddles several) is skipped and named in a warning rather than guessed
  at.

**If a new plan is gazetted:** run `--refresh-masterplan`, then check the log
for the "land uses not in any bucket" warning. A revision that adds a land-use
category still draws it (as `Other`) and names it in that warning; add it to
`BUCKETS` in `masterplan.py` and to the coverage test's list of 33.

---

## 12. Yield, phase and school comparison

### 12.1 Gross rental yield

    gross yield = rent psf x 12 / sale psf

Per-sqft on both sides, so floor area cancels and an HDB block quoted per unit
means the same thing as a condo quoted per sqft. Stored in its own `rentals`
table — a lease and a sale are different events, and a property can have one
without the other — keyed `(source, name, type, period)` and upserted, so a
re-run is idempotent like transactions.

Held deliberately:

- **Gross, never net.** No maintenance, tax, agent fee or vacancy. Labelled as
  such in the panel, because a 6.9% HDB figure is meaningfully different from
  what an owner actually banks.
- **The rent window is period-matched to the prices where it can be.** Where
  the selected price period predates published rents entirely, it falls back
  to the latest quarters *and says so* rather than silently pairing 2019
  prices with 2024 rents.
- **Only HDB quotes a contract count.** URA publishes a quarterly median and
  not the number of leases behind it, so the private card says "12 quarterly
  medians". Calling those 12 contracts would overstate what is known — this
  was in the first cut and was wrong.

### 12.2 Price phase — Momentum / Peaked / Cooling

A least-squares line fitted to **log(psf)** against time over the monthly
medians. Logs because a straight line in log space *is* a constant percentage
growth rate, which is what "rising" means for a price; the slope converts
directly to an annual rate.

The classification turns on **statistical significance, not an invented
threshold**. If the slope's t-statistic can't clear 2, the trend is not
distinguishable from flat and "Peaked" is reported — so a thin, noisy history
lands on Peaked instead of being talked into a direction. Under 6 months of
sales or 18 months of span there is no verdict at all.

Two things this must keep doing:

- **Show the fitted rate in every case, including Peaked.** A reader who
  disagrees can see the number the verdict came from.
- **Say it is not a forecast.** It describes prices already transacted. The
  wording was chosen so it cannot be read as prediction, and the caveat line
  is not decoration.

Sanity check on the current data — the distribution shifts from
momentum-dominant over 5Y (262 vs 36) to peaked-dominant over 2Y (40 vs 18),
which is the market actually cooling and is evidence the significance test is
doing work. Only one property classifies as Cooling; that is honest, not a bug
— Singapore residential prices have risen near-continuously since 2021.

### 12.3 Compare Schools

Clicking a school **toggles** it in or out of a comparison set, so one school
is just the one-element case rather than a separate mode.

- **Scope defaults to "Near all"** — the intersection. Finding properties in
  the overlap of several catchments is the stated purpose; "Near any" is
  offered as the union.
- **Ranked by the *farthest* school, not the nearest.** A property 200 m from
  one school and 1.9 km from another is a worse joint catchment than one
  1.1 km from both, and ranking on the nearest would put it first.
- **"Add another school" ranks candidates the same way** — by distance to the
  farthest existing pick, because a candidate only widens a usable
  intersection if it is near all of them.
- The index badge beside each distance is a **boxed element on its own line**.
  Inline, `1` immediately before `368 m` reads as `1368 m`; that was in the
  first cut and is the kind of thing only looking at rendered output catches.
- `.p-table td` sets `white-space: nowrap` for the transaction table. Project
  names are not short numbers, so the catchment table overrides it — without
  that, long names run over the distance column instead of wrapping.

**`refreshDetailViews()` now refreshes four views, not two.** The catchment
table is built from `visibleProperties()` and their median psf, so it goes
stale on every filter and period change exactly like the panel and the compare
drawer. The updates feed joined the list when it became filter-scoped
(§13.10). This list is the single place that knowledge lives; it has been the
source of the same bug twice already (§7), so **anything new that reads the
filters belongs in it.**

### 12.4 P1 balloting: the cut-off is not a flag

MOE states one sentence per phase naming the distance band the school filled
at. **That band is a cut-off, not a yes/no per band.** "Balloting conducted for
children residing within 1km" means the school ran out *inside* 1 km — so
applicants in 1–2 km and beyond got nothing at all. Rendered as three
independent yes/no flags it tells the reader close to the opposite of what
happened, and this is the row someone makes a purchase decision on.

`band_outcomes` therefore returns one of three states per band:

| | |
|---|---|
| `in` | admitted without balloting — the cut-off was further out |
| `ballot` | balloting decided it — this is the cut-off band |
| `none` | the school filled before reaching this band |

Held deliberately:

- **MOE's own sentence is printed under every table.** The verdict is derived,
  so the source it was derived from stays visible — same principle as showing
  the fitted rate under the price phase.
- **An unrecognised sentence gets no verdict.** One 2025 note explains a PR
  intake cap and names no distance; it shows verbatim with no bands rather
  than a guess, and logs a warning so a new wording is noticed.
- **Zero vacancies means "not conducted", never "everyone got in."** The phase
  did not run. The first cut derived `applicants <= vacancies` → all bands
  admitted, which turned `0 for 0` into an encouraging green row.
- **Only 2A/2B/2C/2C-Supp are shown.** Phases 0 and 1 are sibling and alumni
  phases with no distance rule, so bands against them would be noise.
- **The bands are columns, not a stacked list**, so a phase reads across in one
  line and the three bands can be compared down a column.
- **MOE's sentence is the row tooltip, not a bullet list.** Printing it under
  every table was clutter; the derived verdict still has to be checkable, so it
  rides along on `title`.

**The colours were measured, and the obvious choice failed.** These three sit
in adjacent columns specifically to be compared across, so a traffic light is
the intuitive pick — and it is unreadable. CIEDE2000 on the pair a reader
compares most, "Balloted" against "Filled up":

| palette | worst CVD pair |
|---|---|
| green / orange / red | **3.9** (deuteranopia, light) |
| green / orange / grey | 5.7 |
| blue / orange / grey | **20.5** — shipped |

Red was wrong on meaning too: "Filled up" is not an error, it is "the school
never reached your band", which is what a recessive grey says. Blue for the
admitted state gives up the green-means-good intuition, but the word carries
that and the psf ramp never appears in this table. All three are existing role
tokens, so no new hex entered the palette. Same lesson as §6.1 — the intuitive
palette was rejected by measurement, not by taste.

---

## 13. The sale / rent basis

One chip group beside **Type** switches every number on the map between
transacted sale prices and published median rents. The data for it was already
in `data.json` — `rents` is exported per property with the same `{date, psf}`
shape as `txns`, which is the only reason a toggle this cheap was possible at
all. No ingest change, no extra fetch.

### 13.1 Why it is called `basis`

`state.measure` was taken: it is the psf / %-growth chart toggle, and the two
are independent — *growth in rent* is a sensible thing to look at. `basis`
names the series everything is read from, `measure` names what the chart does
with it.

### 13.2 `BASES` is the only place the two differ

Labels, units, decimal places, legend wording, chart titles and the noun used
in the meta line all live in one table. The alternative — `isRent()` checks
scattered through fifteen render functions — is how the next person misses one
and ships a rent map captioned "price". Adding a third basis should be a table
entry, not an audit.

Everything downstream funnels through four functions (`matchingTxns`,
`medianPsf`, `monthlyMedians`, `psfColour`), so the markers, the sparkline, the
growth figure, the compare chart, the facet counts and the lease histogram all
switched for free.

### 13.3 Two things deliberately do *not* switch

- **Gross yield.** It is the *ratio* between the two bases, so reading its
  denominator from the active one would divide rent by rent and report **1200%
  on every marker** the moment the toggle moved. `rentalYield` now derives sale
  transactions itself via `saleTxns()` rather than trusting the caller's
  series. The yield is identical in both modes, which is the correct answer and
  the fastest way to spot a regression: flip the toggle, the number must not
  move.
- **Price phase.** Fitted to log(sale psf), and §12.2's wording is specific to
  prices ("describes prices already transacted"). It stays sale-based in both
  modes and is labelled "Price phase", so it reads correctly either way. A rent
  phase is a reasonable future feature; it is not this one silently renamed.

### 13.4 The threshold ladder had to reach below $5

`buildThresholds` rounds band edges to a sensible step, and the ladder stopped
at 5 — fine for sale psf at $300–3,200, useless for rent at $0.38–7.35. It
returned `[0, 5]`: **one colour band for the whole map**, and it failed
silently because a legend with one swatch still renders. The ladder now reaches
0.1, and the band edges are re-rounded through `toFixed(2)` because 0.25-steps
in binary floating point land on `2.4500000000000002` and print as that.

Found by running the real numbers through the function, not by reading it —
the same way §5.4 and §5.12 were found.

Worth knowing: rent spreads across the five bands *better* than sale does
(15/491/440/20/7 against 640/130/38/21/1 in the default period). The sale ramp
is the skewed one; that is the data, not the scale.

### 13.5 The time axis stays the sale months

Rents begin 2021-01, URA's only 2023Q3, against sales from 2017-01. Rebuilding
the slider per basis would resize the control under the reader on every toggle,
so the axis is always the sale months and the early years simply hold no rent.
The empty state names that reason first, because an empty rent map in a 5Y
period is far more likely to be "rents start in 2021" than any filter.

### 13.6 Counts in rent mode are not transactions

HDB publishes a monthly figure *with* the contract count behind it; URA
publishes a quarterly median and **not** the number of leases (§12.1). So the
stat is labelled **Months** for HDB and **Quarters** for URA, the contract row
reads "not published" for URA rather than showing a number, and the URA rent
table has no Contracts column at all — an empty column invites the reader to
assume a count. Calling URA's twelve quarters "12 transactions" was wrong in
the first cut of the yield card and would have been wrong again here.

### 13.7 Size, price and storey are disabled, not ignored

A rent point has a date, a psf and a count, and nothing else — no price, no
floor area, no storey. Applying any of those bounds to it would reject every
row for failing a test it has no field for, so in rent mode all six inputs are
`disabled`, dimmed together, and carry a note saying why. They also stop
counting toward the filter badge — whatever is still typed into a disabled box
is not narrowing anything.

The storey banding hint and the rent note share one full-width slot and swap:
in rent mode there is no storey to band, so explaining the banding there would
be noise. The hint sits in that slot rather than under its own inputs because
the filter row is `align-items: flex-end` — a caption inside one block makes it
taller than its siblings and lifts its inputs out of line with Size and
Price.

### 13.8 `setBasis` is a filter path, so it ends at `refreshDetailViews()`

Like `setSource`, it does not go through `applyFilters`, so it repeats the same
work by hand: swap the threshold set, re-render the legend, re-sync the badge,
the model counts and the lease histogram, refit the markers, and *then* refresh
the detail views. Without that last call an open panel keeps showing sale
figures under a rent heading — the exact bug class §7 and §12.3 both exist to
prevent, which has now shipped twice.

It refits rather than keeping the viewport, because rent coverage is a
different set of properties (973 against 829 in the default period) and the old
viewport can leave the map parked over blank ground.

### 13.9 Several hundred properties have no rent and never will

~18% of the watchlist (§5.12) — 294 at the time of writing, and the figure moves
with every watchlist addition, so read it off the meta line rather than from
here. They drop off the map in rent mode, so that line says `N with no
published rent` beside the mapped count rather than
letting the number quietly fall. Same rule the yield card already follows:
state the reason, never a blank or a zero.

---

### 13.10 The "What's new" panel is filter-scoped — and says so

This reverses the panel's original rule, so the reasoning on both sides is
worth keeping.

**It was built outside the filter system on purpose.** Every other view
answers "what do the filters select"; this one answered "what arrived since
last week", and wiring it to the global filters would mean the default 1Y
period hides a backfilled 2022 sale while a reader who had narrowed to a price
band sees an empty panel — the controls suppressing exactly what the panel
exists to surface.

**It is now in the filter system**, because the question people actually
bring to it is narrower: *what arrived, among the stock I am shortlisting*. A
reader filtered to 5-room flats over 1,200 sqft does not want this week's
condo caveats. So `refreshDetailViews()` renders it (§12.3) and every filter
reaches it — source, models, lease, period, size and price.

What makes that safe is that **the original objection was real and is
answered explicitly on screen**, not designed away:

- The **hidden count is always printed** when any filter is active —
  "250 of 409 … hidden by your 2 active filters" — and so is the reassuring
  case, "All 409 … match your 1 active filter". Silence would leave the reader
  to infer which, and the inference is exactly the one that goes wrong.
- When the filters hide **everything**, the empty state says so in those words
  rather than "a quiet refresh is normal". A filtered-out feed and a genuinely
  quiet week look identical and mean opposite things. The note is suppressed in
  that case so the message is not stated twice in two voices.
- **Two time axes meet here and they are not the same.** The panel's own range
  chips scope by *arrival* — which refresh brought the row — and the period
  slider by *transaction date*. Both apply. This is the one genuinely confusing
  pairing in the panel, and the hidden count is what makes it legible.
- The **badge stays unfiltered**. It reports what the refresh brought in, not
  what the filters select; a badge that moved while you dragged a slider stops
  reading as a notification. The panel reconciles the two.
- The **backfill note cannot be filtered** — it is computed from the batch
  totals (`backfill_of`, per source and area), not from the itemised rows, so
  no size or model filter can narrow it. When a filter is active the note says
  that outright rather than letting the number look filtered.

Two things that did **not** change:

- `psfText()` defaults to the **active basis**. Every call in this panel passes
  `"sale"` explicitly, because the feed is sale data in both modes — left to
  default, every psf in it would render with rent's two decimals the moment
  someone flipped the Rent chip. Same trap as §13.3. This matters more now, not
  less: `setBasis` is a filter path (§13.8), so it reaches this panel.
- Size and price are **skipped in rent mode**, exactly as `matchingTxns()`
  skips them and `activeFilterCount()` declines to count them (§13.7). A rent
  point has no price and no floor area; applying those bounds to the feed in
  rent mode would empty it against fields the basis does not have.

Property-level filters are read off the matching marker. A feed row whose
property is not in `data.json` is judged on source alone rather than hidden
for facts we do not have — the same reasoning that lets an unknown lease pass
any minimum.

The panel's own source chip still scopes everything inside it, headline
figures and the backfill note alike (§5.19); it is applied before the global
filters, so the two compose rather than override each other.
