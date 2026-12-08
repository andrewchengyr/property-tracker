/* SG Property Tracker — map + time filter + per-property history.
   Vanilla JS, no build step. Reads data.json produced by `python -m ingest.run`.

   Encoding: colour = median price per sqft (sequential, one hue, fixed scale);
   shape = source (circle private / rounded square HDB). Two channels, two jobs —
   so the time filter changes a marker's value without ever changing what its
   shape means. */

(() => {
  "use strict";

  const SG_CENTRE = [1.3521, 103.8198];
  const PSF_STEPS = 5;

  const $ = (id) => document.getElementById(id);
  const el = {
    meta: $("meta"), map: $("map"), legend: $("legend"), legendScale: $("legendScale"),
    stage: document.querySelector(".stage"), hoverCard: $("hoverCard"),
    panel: $("panel"), panelBody: $("panelBody"), panelClose: $("panelClose"),
    scrim: $("scrim"), rangeStart: $("rangeStart"), rangeEnd: $("rangeEnd"),
    rangeLabel: $("rangeLabel"), drFill: $("drFill"),
    reset: $("reset"),
    moreFilters: $("moreFilters"), moreToggle: $("moreToggle"),
    filterCount: $("filterCount"), emptyNote: $("emptyNote"),
    minSqft: $("minSqft"), maxSqft: $("maxSqft"),
    minPrice: $("minPrice"), maxPrice: $("maxPrice"),
    minStorey: $("minStorey"), maxStorey: $("maxStorey"),
    minLease: $("minLease"), leaseLabel: $("leaseLabel"), leaseFill: $("leaseFill"),
    leaseHist: $("leaseHist"), leaseFh: $("leaseFh"),
    modelChips: $("modelChips"), sourceChips: $("sourceChips"),
    basisChips: $("basisChips"), legendTitle: $("legendTitle"), valueNote: $("valueNote"),
    storeyHint: $("storeyHint"),
    schoolsToggle: $("schoolsToggle"), legendSchool: $("legendSchool"),
    landToggle: $("landToggle"), legendLand: $("legendLand"), legendLu: $("legendLu"),
    compareToggle: $("compareToggle"), compareBar: $("compareBar"),
    compareSearch: $("compareSearch"), compareResults: $("compareResults"),
    compareSlots: $("compareSlots"), compareHint: $("compareHint"),
    compareCount: $("compareCount"), comparePanel: $("comparePanel"),
    compareBody: $("compareBody"), compareClear: $("compareClear"),
    compareClose: $("compareClose"), cmpScope: $("cmpScope"),
    cmpModeChips: $("cmpModeChips"), cmpChartTitle: $("cmpChartTitle"),
    cmpChartSub: $("cmpChartSub"),
    presets: $("presets"),
    newsToggle: $("newsToggle"), newsPanel: $("newsPanel"), newsBody: $("newsBody"),
    newsClose: $("newsClose"), newsScope: $("newsScope"), newsCount: $("newsCount"),
    newsRangeChips: $("newsRangeChips"), newsSourceChips: $("newsSourceChips"),
  };

  /** The transaction-level value bounds, as one list of [state key, input].
   *
   *  Three separate loops used to repeat the same four-element literal — and
   *  the state keys were spelled out a fourth time in `resetView`. Adding a
   *  bound meant finding all four; miss one and you get a filter that can't be
   *  reset, or isn't read, or stays live in rent mode where its field doesn't
   *  exist. Exactly the "applied in one place and not another" failure this
   *  codebase keeps repeating, so a new bound is now one line here. */
  const VALUE_FILTERS = [
    ["minSqft", el.minSqft], ["maxSqft", el.maxSqft],
    ["minPrice", el.minPrice], ["maxPrice", el.maxPrice],
    ["minStorey", el.minStorey], ["maxStorey", el.maxStorey],
  ];
  const VALUE_INPUTS = VALUE_FILTERS.map(([, input]) => input);

  const state = {
    properties: [], months: [], thresholds: [],
    // Which series every number on screen is read from: transacted sale
    // prices, or published median rents. Named `basis` rather than `measure`
    // because `measure` is already the psf/%-growth chart toggle, and the two
    // are independent — you can look at growth in rent.
    basis: "sale", thresholdsBy: {},
    source: "ALL", startIdx: 0, endIdx: 0,
    // null means unbounded — an empty box is "no limit", not zero.
    minSqft: null, maxSqft: null, minPrice: null, maxPrice: null,
    // Floor bounds, read against a *band* rather than a storey — see
    // `passesStorey`. Null is unbounded, like the others.
    minStorey: null, maxStorey: null,
    minLease: 0, leaseMax: 99,
    // Empty set means "all models" — the same "unset = no bound" rule the
    // numeric filters use, rather than pre-selecting everything.
    models: new Set(), allModels: [],
    selectedId: null, markers: new Map(), chart: null,
    schools: [], showSchools: false,
    // Multi-select: the catchment question is about overlap, so one school
    // is just the one-element case rather than a separate mode.
    schoolPicks: [], schoolScope: "all",
    // The land-use overlay is ~3.8 MB over the wire, so it is fetched on
    // first use and then kept — `land` null means "not fetched yet", not
    // "empty".
    land: null, showLand: false, landPending: false,
    compareMode: false, compare: [], cmpChart: null,
    // Shared by the panel chart and the compare chart — they are mutually
    // exclusive views, so one preference rather than two that can disagree.
    measure: "psf",
    // id → slot 0-2. Held separately from `compare` (which is display order)
    // so a property keeps its colour and key when the order changes or
    // another property is removed — colour follows the entity, not its rank.
    slotOf: new Map(),
    // The updates feed. `news` null means "not loaded" — the control is
    // hidden outright when updates.json isn't there, the same way the school
    // and land-use layers degrade. Its range and source chips are its own, but
    // the panel *is* scoped by the global filters as of §13.10's revision.
    news: null, newsOpen: false, newsRange: "latest", newsSource: "ALL",
    newsExpanded: new Set(),
  };

  // Three is the cap: beyond that the columns stop being readable side by side
  // and the chart stops being a comparison.
  const COMPARE_MAX = 3;

  // Categorical slots 1-3, validated all-pairs in both modes. Position in this
  // list is fixed to selection order, so a colour never changes meaning when
  // another property is removed. Numbers on the markers carry the same
  // identity, so it is never colour alone.
  const CMP_COLOURS = ["--cmp-1", "--cmp-2", "--cmp-3"];

  // Primary 1 registration priority is distance-banded: inside 1 km, then
  // 1–2 km, then beyond. Both rings are drawn because the second band is a
  // real tier, not decoration.
  const P1_BANDS = [1000, 2000];
  const EARTH_R = 6371000;

  // Anchored to the newest month in the data, not to today: the datasets lag
  // reality by weeks, so "1Y" from today would clip the most recent month.
  // `years` follows the same-date-last-year convention used by price charts.
  // The period the map opens on, and the one Reset returns to. Recent prices
  // are the ones worth looking at first; the full history is one chip away.
  // Falls back to the full range when there isn't a year of data yet.
  const DEFAULT_PERIOD = "1y";

  const PERIOD_PRESETS = [
    { id: "ytd", label: "YTD" },
    { id: "1y", label: "1Y", years: 1 },
    { id: "2y", label: "2Y", years: 2 },
    { id: "3y", label: "3Y", years: 3 },
    { id: "5y", label: "5Y", years: 5 },
    { id: "7y", label: "7Y", years: 7 },
    { id: "10y", label: "10Y", years: 10 },
    { id: "all", label: "All" },
  ];

  // ── the two bases ─────────────────────────────────────────────────────

  /** Sale and rent are the same shape — a dated series with a `psf` on each
   *  point — which is why one toggle can switch the whole map. Everything that
   *  differs between them lives here rather than in a scatter of `if` checks,
   *  so adding a third basis later is a table entry, not an audit.
   *
   *  What does *not* switch: gross yield and the price phase. Yield is the
   *  ratio between the two bases, so it is meaningless to read it from one of
   *  them; phase is fitted to sale prices and its wording is specific to them
   *  (§12.2). Both stay sale-based in either mode and are labelled as such. */
  const BASES = {
    sale: {
      label: "Sale",
      series: (p) => p.txns || [],
      // Sale psf runs $300–3,200, rent $0.40–7.40 a month. Same ramp, same
      // five steps, different thresholds and different precision — a shared
      // `$673` formatter would print rent as `$3`.
      decimals: 0,
      unit: "psf",
      heroUnit: "per sqft",
      legendTitle: "Median price per sqft",
      chartTitle: "Price per sqft over time",
      growthTitle: "Growth in price per sqft",
      noun: "transactions",
    },
    rent: {
      label: "Rent",
      series: (p) => p.rents || [],
      decimals: 2,
      unit: "psf/mo",
      heroUnit: "per sqft, per month",
      legendTitle: "Median rent per sqft, per month",
      chartTitle: "Rent per sqft over time",
      growthTitle: "Growth in rent per sqft",
      noun: "rent figures",
    },
  };

  const basis = () => BASES[state.basis];
  const isRent = () => state.basis === "rent";

  /** The active series for a property, before any filtering. */
  const seriesOf = (prop) => basis().series(prop);

  /** Sale transactions regardless of the active basis.
   *
   *  Yield divides rent by *sale* psf, so feeding it the active series would
   *  make it divide rent by rent and report 1200% the moment the toggle moved.
   *  Phase is sale-only for the same reason it always was. */
  function saleTxns(prop) {
    const [from, to] = rangeBounds();
    return (prop.txns || []).filter((t) => t.date >= from && t.date <= to);
  }

  /** How many points a property's rent series carries, said honestly.
   *
   *  HDB publishes a monthly figure with the contract count behind it; URA
   *  publishes a quarterly median and *not* the number of leases (§12.1).
   *  Calling URA's twelve quarters "12 transactions" overstates what is known
   *  — that was in the first cut of the yield card and was wrong then too. */
  function countLabel(prop) {
    if (!isRent()) return "Transactions";
    return prop.source === "HDB" ? "Months" : "Quarters";
  }

  /** Contracts behind the series, where the source actually publishes them. */
  function contractsOf(prop, points) {
    if (!isRent() || prop.source !== "HDB") return null;
    const n = points.reduce((a, r) => a + (r.n || 0), 0);
    return n || null;
  }

  // ── formatting ────────────────────────────────────────────────────────

  const sgd = new Intl.NumberFormat("en-SG", {
    style: "currency", currency: "SGD", maximumFractionDigits: 0,
  });
  const num = new Intl.NumberFormat("en-SG");

  const money = (v) => (v == null ? "—" : sgd.format(v));
  /** `b` overrides the active basis, for the places that deliberately mix the
   *  two — the yield note prints a rent and a sale psf in one sentence. */
  const psfText = (v, b = state.basis) => {
    if (v == null) return "—";
    const d = BASES[b].decimals;
    return "$" + v.toLocaleString("en-SG",
      { minimumFractionDigits: d, maximumFractionDigits: d });
  };

  function monthLabel(iso) {
    const [y, m] = iso.split("-");
    return ["Jan", "Feb", "Mar", "Apr", "May", "Jun",
            "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][+m - 1] + " " + y;
  }

  const shortMonth = (iso) => {
    const [y, m] = iso.split("-");
    return ["Jan", "Feb", "Mar", "Apr", "May", "Jun",
            "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][+m - 1] + " " + y.slice(2);
  };

  function median(values) {
    if (!values.length) return null;
    const s = [...values].sort((a, b) => a - b);
    const mid = s.length >> 1;
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
  }

  const cssVar = (name) =>
    getComputedStyle(document.documentElement).getPropertyValue(name).trim();

  const MS_PER_YEAR = 365.2425 * 24 * 3600 * 1000;

  /** [[YYYY-MM-01, median psf], …] in date order — the basis for the chart,
   *  the sparkline and the growth rate, so all three tell the same story. */
  function monthlyMedians(txns) {
    const byMonth = new Map();
    for (const t of txns) {
      if (t.psf == null) continue;
      if (!byMonth.has(t.date)) byMonth.set(t.date, []);
      byMonth.get(t.date).push(t.psf);
    }
    return [...byMonth.keys()].sort().map((m) => [m, median(byMonth.get(m))]);
  }

  /** Compound annual growth in psf across the selected period.
   *
   *  Measured between the first and last *monthly median* rather than the
   *  first and last individual caveat, so one high-floor outlier at either end
   *  can't set the headline rate. Under a year there is no annual rate to
   *  report, so the plain change is returned instead. */
  function growth(txns) {
    const series = monthlyMedians(txns);
    if (series.length < 2) return null;

    const [firstDate, from] = series[0];
    const [lastDate, to] = series[series.length - 1];
    if (!from || !to || from <= 0) return null;

    const years = (Date.parse(lastDate) - Date.parse(firstDate)) / MS_PER_YEAR;
    if (years <= 0) return null;

    return {
      years,
      from,
      to,
      total: to / from - 1,
      annual: years >= 1 ? Math.pow(to / from, 1 / years) - 1 : null,
      firstDate,
      lastDate,
    };
  }

  /** Cumulative change and its annualised equivalent at one point in a series.
   *
   *  Same rule as the headline growth figure: under a year there is no annual
   *  rate to quote, because annualising four months of data extrapolates it to
   *  a year it hasn't lived through. At the final point this returns exactly
   *  what growth() reports, which is the point of sharing the maths. */
  function growthAt(base, value, baseMonth, month) {
    const cum = value / base - 1;
    const years = (Date.parse(month) - Date.parse(baseMonth)) / MS_PER_YEAR;
    return {
      cum,
      years,
      annual: years >= 1 ? Math.pow(1 + cum, 1 / years) - 1 : null,
    };
  }

  function pct(v) {
    if (v == null) return "—";
    const s = (v * 100).toFixed(1);
    return (v > 0 ? "+" : "") + s + "%";
  }

  /** Gross rental yield: a year of rent as a share of capital value.
   *
   *      annual rent psf / sale psf
   *
   *  Both sides are per sqft, so floor area cancels and an HDB block quoted
   *  per unit means the same thing as a condo quoted per sqft.
   *
   *  **Gross, not net** — no maintenance, tax, agent fee or vacancy. And the
   *  rent window rarely matches the price window: URA publishes quarterly
   *  medians only from 2023, HDB monthly from 2021, so a 10-year price filter
   *  has no rent to pair with its early years. Rather than silently blending
   *  2019 prices with 2024 rents, the rent is taken from the overlap and the
   *  span actually used is reported back for the caption to state. */
  function rentalYield(prop) {
    const rents = prop.rents || [];
    // Deliberately the sale series, not the active one. Reading the
    // denominator from the toggle would divide rent by rent the moment the
    // map switched to rent and report a 1200% yield on every marker.
    const txns = saleTxns(prop);
    if (!rents.length || !txns.length) return null;

    const psf = medianPsf(txns);
    if (!psf) return null;

    const from = txns[0].date;
    const to = txns[txns.length - 1].date;
    let window = rents.filter((r) => r.date >= from && r.date <= to);

    // No overlap at all — the price period predates published rents. Fall back
    // to the most recent four quarters and say so, because a yield from the
    // freshest rent is more use than no yield.
    const matched = window.length > 0;
    if (!matched) window = rents.slice(-4);
    if (!window.length) return null;

    const rent = median(window.map((r) => r.psf));
    if (!rent) return null;

    return {
      value: (rent * 12) / psf,
      rentPsf: rent,
      psf,
      matched,
      months: window.length,
      contracts: window.reduce((a, r) => a + (r.n || 0), 0),
      firstDate: window[0].date,
      lastDate: window[window.length - 1].date,
    };
  }

  /** Where the price trend sits: Momentum (rising), Peaked (stabilised),
   *  Cooling (falling).
   *
   *  This describes prices that have already happened. It is not a forecast,
   *  and it is deliberately built so it cannot pretend to be one.
   *
   *  A least-squares line is fitted to log(psf) against time, over the monthly
   *  medians — logs because a straight line in log space *is* a constant
   *  percentage growth rate, which is what "rising" means for a price. The
   *  slope converts directly to an annual rate.
   *
   *  The classification then turns on statistical significance rather than an
   *  invented threshold. If the slope's t-statistic can't clear 2 — roughly a
   *  95% interval that excludes zero — the trend is not distinguishable from
   *  flat, and flat is what gets reported. Thin or noisy histories therefore
   *  land on "Peaked" rather than being talked into a direction, and anything
   *  under 6 months of sales or 18 months of span gets no verdict at all. */
  const PHASE_MIN_MONTHS = 6;
  const PHASE_MIN_SPAN_YEARS = 1.5;
  const PHASE_T = 2;

  function phase(txns) {
    const series = monthlyMedians(txns).filter(([, v]) => v > 0);
    if (series.length < PHASE_MIN_MONTHS) return null;

    const t0 = Date.parse(series[0][0]);
    const xs = series.map(([d]) => (Date.parse(d) - t0) / MS_PER_YEAR);
    const ys = series.map(([, v]) => Math.log(v));
    const span = xs[xs.length - 1];
    if (span < PHASE_MIN_SPAN_YEARS) return null;

    const n = xs.length;
    const mx = xs.reduce((a, b) => a + b, 0) / n;
    const my = ys.reduce((a, b) => a + b, 0) / n;
    let sxx = 0, sxy = 0;
    for (let i = 0; i < n; i++) {
      sxx += (xs[i] - mx) ** 2;
      sxy += (xs[i] - mx) * (ys[i] - my);
    }
    if (sxx <= 0) return null;

    const slope = sxy / sxx;
    const intercept = my - slope * mx;

    // Residual spread gives the standard error of the slope, and with it the
    // honest answer to "could this line just as easily be flat?"
    let sse = 0, sst = 0;
    for (let i = 0; i < n; i++) {
      sse += (ys[i] - (intercept + slope * xs[i])) ** 2;
      sst += (ys[i] - my) ** 2;
    }
    const se = Math.sqrt(sse / (n - 2) / sxx);
    const t = se > 0 ? slope / se : 0;

    const significant = Math.abs(t) >= PHASE_T;
    const key = !significant ? "peaked" : slope > 0 ? "momentum" : "cooling";

    return {
      key,
      label: { momentum: "Momentum", peaked: "Peaked", cooling: "Cooling" }[key],
      annual: Math.exp(slope) - 1,     // the fitted rate, shown either way
      t,
      significant,
      r2: sst > 0 ? Math.max(0, 1 - sse / sst) : 0,
      months: n,
      years: span,
      firstDate: series[0][0],
      lastDate: series[series.length - 1][0],
    };
  }

  /** A term measured in centuries is not a countdown.
   *
   *  URA records perpetuity as a sentinel term, and uses more than one: 999,
   *  9999 and 999999 all appear in the live feed. For every question this app
   *  asks, such a lease behaves exactly like freehold — it clears any minimum,
   *  and "years left" is not a number anyone is weighing.
   *
   *  Excluding them from `yearsLeft` is also what keeps the lease *scale*
   *  honest. The slider's ceiling is the longest lease present, so three
   *  sentinel rows out of 1,929 stretched it to 10,000 years and left 99% of
   *  the track dead travel; the histogram divides 100 units of width across
   *  the bands, so the same three rows made it 2,000 bands wide and every bar
   *  came out `width="-0.65"`. Handled here, in the one function every lease
   *  read goes through, rather than at the six call sites. §6.2
   *
   *  The term itself is not lost: `tenure_label` still reports it verbatim in
   *  the property panel, the same way an unparseable tenure is surfaced as-is
   *  rather than guessed at. */
  const PERPETUAL_YEARS = 900;

  /** Lease position as of today, so the countdown stays right between runs. */
  function lease(prop) {
    const label = prop.tenure_label || "";
    if (!prop.lease_start || !prop.lease_years) {
      return { label, yearsLeft: null, expiry: null };
    }
    const expiry = prop.lease_start + prop.lease_years;
    // Perpetual: keep the expiry (it is a true fact) but no countdown.
    if (prop.lease_years >= PERPETUAL_YEARS) {
      return { label, expiry, yearsLeft: null };
    }
    const now = new Date();
    const elapsed = (now - Date.parse(`${prop.lease_start}-01-01`)) / MS_PER_YEAR;
    return { label, expiry, yearsLeft: Math.max(0, prop.lease_years - elapsed) };
  }

  function sparkline(series, w = 172, h = 38) {
    if (series.length < 2) return "";
    const vals = series.map((s) => s[1]);
    const lo = Math.min(...vals), hi = Math.max(...vals);
    const span = hi - lo || 1;
    const pts = series.map((s, i) => {
      const x = 1 + (i / (series.length - 1)) * (w - 2);
      const y = h - 2 - ((s[1] - lo) / span) * (h - 4);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });
    const [lx, ly] = pts[pts.length - 1].split(",");
    return `<svg class="spark" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}"
              preserveAspectRatio="none" aria-hidden="true">
      <polyline points="${pts.join(" ")}" fill="none" stroke="currentColor"
                stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
      <circle cx="${lx}" cy="${ly}" r="2.6" fill="currentColor"/>
    </svg>`;
  }

  // ── colour scale ──────────────────────────────────────────────────────
  // Computed once from the whole dataset and then held fixed: moving the time
  // slider must change a marker's value, never the meaning of a colour.

  function buildThresholds(allPsf) {
    if (!allPsf.length) return [];
    const min = Math.min(...allPsf), max = Math.max(...allPsf);
    if (min === max) return [];
    const width = (max - min) / PSF_STEPS;
    // The ladder has to reach rent as well as sale. Sale psf bands are
    // hundreds wide; rent bands are fractions of a dollar, and stopping the
    // ladder at 5 collapsed every rent threshold onto 0 and 5 — one band for
    // the whole map, failing silently because a legend with one swatch still
    // renders. Found by running the real numbers through it, not by reading.
    const round =
      width > 400 ? 100 : width > 150 ? 50 : width > 40 ? 10
      : width > 4 ? 5 : width > 2 ? 1 : width > 0.8 ? 0.5
      : width > 0.4 ? 0.25 : 0.1;
    const out = [];
    for (let i = 1; i < PSF_STEPS; i++) {
      // Re-rounded through a fixed number of places: 0.25-steps in binary
      // floating point land on 2.4500000000000002 and print as that.
      out.push(+(Math.round((min + width * i) / round) * round).toFixed(2));
    }
    return [...new Set(out)];
  }

  function psfColour(psf) {
    if (psf == null) return cssVar("--psf-none");
    let bin = 0;
    while (bin < state.thresholds.length && psf >= state.thresholds[bin]) bin++;
    return cssVar(`--psf-${Math.min(bin + 1, PSF_STEPS)}`);
  }

  function renderLegend() {
    const t = state.thresholds;
    const bands = t.length ? t.length + 1 : 1;
    let html = "";
    for (let i = 0; i < bands; i++) {
      const tick = i === 0 ? "" : psfText(t[i - 1]);
      html += `<div class="legend-step">
                 <div class="legend-swatch" style="background:var(--psf-${i + 1})"></div>
                 <div class="legend-tick">${tick}</div>
               </div>`;
    }
    el.legendScale.innerHTML = html;
    if (el.legendTitle) el.legendTitle.textContent = basis().legendTitle;
    el.legend.hidden = false;
  }

  // ── time filtering ────────────────────────────────────────────────────

  const rangeBounds = () => [state.months[state.startIdx], state.months[state.endIdx]];

  /** A storey band as `[lowest, highest]` floor, or null when the source
   *  doesn't give one.
   *
   *  The two sources spell the same fact differently *and* at different
   *  granularity: HDB publishes 3-floor bands as `04 TO 06`, URA 5-floor bands
   *  as `06-10` (§5.13 again — enumerate both sides before trusting a shared
   *  field). Parsed to numbers once, here, so no caller has to know which
   *  spelling it is holding; a filter that compared the strings would have
   *  worked on one source and silently ignored the other. */
  function storeyBand(raw) {
    if (!raw) return null;
    const nums = String(raw).match(/\d+/g);
    if (!nums) return null;
    const lo = +nums[0];
    const hi = nums.length > 1 ? +nums[1] : lo;
    return lo <= hi ? [lo, hi] : [hi, lo];
  }

  /** Does a transaction's storey band fall inside the selected floor range?
   *
   *  Overlap, not containment, and the difference is not a detail. A band is
   *  *partial* information; a missing floor area is *none*. Ask for the 7th
   *  floor up and containment throws away URA's `06-10` — with it every
   *  genuine 7th-to-10th floor private sale, because 5-floor bands almost
   *  never line up with a round minimum. Overlap keeps that band and overstates
   *  by at most four floors. For a shortlisting tool, hiding stock that does
   *  qualify is the worse failure of the two, and the exact band stays printed
   *  in the panel and the transaction tables — the coarse filter never costs
   *  you the underlying fact, the same rule MODEL_GROUPS follows.
   *
   *  A row with no band at all is excluded, like a row with no area: there is
   *  nothing to argue from either way. Nothing in either dataset hits this
   *  today; rent points do, which is why the control is disabled in rent mode
   *  rather than quietly dropping every rent figure. */
  function passesStorey(raw) {
    const { minStorey, maxStorey } = state;
    if (minStorey == null && maxStorey == null) return true;
    const band = storeyBand(raw);
    if (!band) return false;
    if (minStorey != null && band[1] < minStorey) return false;
    if (maxStorey != null && band[0] > maxStorey) return false;
    return true;
  }

  /** Transactions surviving every transaction-level filter: period, size,
   *  price and storey. A property whose transactions are all excluded drops off
   *  the map, which is what makes "5-room over 1,200 sqft above the 10th floor
   *  under $1.2M" answerable. */
  function matchingTxns(prop) {
    const [from, to] = rangeBounds();
    const { minSqft, maxSqft, minPrice, maxPrice } = state;
    const points = seriesOf(prop);

    // A rent point has a date and a psf and nothing else — no price, no floor
    // area. The value filters are disabled in rent mode rather than applied to
    // fields that don't exist, which would drop every row for failing a bound
    // it has no way to satisfy.
    if (isRent()) return points.filter((t) => t.date >= from && t.date <= to);

    return points.filter((t) => {
      if (t.date < from || t.date > to) return false;
      if (minPrice != null && !(t.price >= minPrice)) return false;
      if (maxPrice != null && !(t.price <= maxPrice)) return false;
      if (minSqft != null || maxSqft != null) {
        // A row with no area can't satisfy a size bound; excluding it beats
        // silently passing it through as if it had.
        if (t.area_sqft == null) return false;
        if (minSqft != null && t.area_sqft < minSqft) return false;
        if (maxSqft != null && t.area_sqft > maxSqft) return false;
      }
      if (!passesStorey(t.storey)) return false;
      return true;
    });
  }

  function medianPsf(txns) {
    return median(txns.map((t) => t.psf).filter((p) => p != null));
  }

  /** Years remaining on the lease, or null when the question doesn't apply
   *  (freehold) or the data doesn't say. */
  function yearsLeft(prop) {
    return lease(prop).yearsLeft;
  }

  /** Several HDB flat models answer the same question, so the chips group them.
   *
   *  `Improved`, `Model A` and `Standard` are HDB's generational names for the
   *  ordinary flat — nobody shortlists by which decade the layout dates from —
   *  and a maisonette is a maisonette whether or not HDB called it `Model A`.
   *  Collapsing them turns eleven chips into seven and puts the counts where a
   *  decision actually gets made.
   *
   *  Grouping is a *filtering* decision only. Detail views (the panel, compare
   *  columns, the search list) keep showing the exact model, the same way the
   *  land-use layer buckets its colours but names the precise use on hover —
   *  the grouping must never cost you the underlying fact. */
  const MODEL_GROUPS = {
    "Improved": "HDB",
    "Model A": "HDB",
    "Standard": "HDB",
    "Maisonette": "Maisonette",
    "Model A-Maisonette": "Maisonette",
  };

  /** Property-level filters. Lease is a fact about the building, not about any
   *  one transaction, so it hides the property outright. Freehold and
   *  unknown-lease properties pass any minimum — a freehold outlasts every
   *  threshold, and hiding what we can't assess would quietly lose data. */
  const modelOf = (p) => {
    const raw = p.model || p.flat_model || p.type || "";
    return MODEL_GROUPS[raw] || raw;
  };

  /** Property-level filters, with one optionally skipped.
   *
   *  Skipping is what makes a facet honest: a model chip's count and the lease
   *  histogram each have to ignore their own filter, or selecting a value
   *  would zero everything else and there'd be nothing left to navigate by.
   *  One function so the three callers can't drift apart. */
  function passesProperty(p, skip) {
    if (skip !== "source" && state.source !== "ALL" && p.source !== state.source) {
      return false;
    }
    if (skip !== "model" && state.models.size && !state.models.has(modelOf(p))) {
      return false;
    }
    if (skip !== "lease" && state.minLease > 0) {
      const left = yearsLeft(p);
      // Freehold and unknown-lease pass any minimum: a freehold outlasts every
      // threshold, and hiding what can't be assessed would quietly lose data.
      if (left != null && left < state.minLease) return false;
    }
    return true;
  }

  function visibleProperties() {
    return state.properties.filter((p) => passesProperty(p));
  }

  function activeFilterCount() {
    let n = 0;
    if (state.source !== "ALL") n++;
    // Size and price are disabled in rent mode, so whatever is still typed in
    // them is not narrowing anything and must not be counted as though it is.
    if (!isRent()) {
      for (const [key] of VALUE_FILTERS) if (state[key] != null) n++;
    }
    if (state.minLease > 0) n++;
    if (state.models.size) n++;
    if (state.startIdx > 0 || state.endIdx < state.months.length - 1) n++;
    return n;
  }

  /** One writer for the badge, called by both filter paths *and* by boot —
   *  the period no longer starts at the full range, so a badge that was only
   *  written on the first interaction would sit empty over a filtered map and
   *  then pop to 1 the moment anything was touched. */
  function syncFilterBadge() {
    const n = activeFilterCount();
    el.filterCount.textContent = String(n);
    el.filterCount.hidden = n === 0;
  }

  /** Great-circle distance in metres. Straight-line "as the crow flies" is
   *  exactly what MOE uses for P1 — not walking or driving distance. */
  function distanceM(aLat, aLng, bLat, bLng) {
    const toRad = Math.PI / 180;
    const dLat = (bLat - aLat) * toRad;
    const dLng = (bLng - aLng) * toRad;
    const s =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(aLat * toRad) * Math.cos(bLat * toRad) * Math.sin(dLng / 2) ** 2;
    return 2 * EARTH_R * Math.asin(Math.sqrt(s));
  }

  // ── map ───────────────────────────────────────────────────────────────

  let map, layer;

  function initMap() {
    map = L.map(el.map, { zoomControl: true, attributionControl: true })
      .setView(SG_CENTRE, 12);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }).addTo(map);
    // Land parcels under the rings, rings under the school markers, all of
    // them under the property markers — the properties are the subject and
    // everything else is context. Added in that order because layers within
    // the overlay pane stack by insertion.
    landLayer = L.layerGroup().addTo(map);
    ringLayer = L.layerGroup().addTo(map);
    schoolLayer = L.layerGroup().addTo(map);
    layer = L.layerGroup().addTo(map);
    map.on("zoomend moveend", updateLabels);
    map.on("movestart zoomstart", hideHoverCard);   // never leave it stranded
  }

  // Leaflet solves fitBounds against the container's pixel size, so a fit
  // issued before first layout resolves to zoom 0 — the whole world. That is
  // the normal case here, not an edge case: data.json is local and resolves
  // long before the render-blocking Leaflet stylesheet arrives from the CDN,
  // so at that moment the map has no size at all. Wait for a real one.
  let sizeObserver = null;

  function whenMapSized(fn) {
    sizeObserver?.disconnect();
    let lastH = -1;

    // Not merely "non-zero" — the header is still settling as chips wrap and
    // fonts land, so the first non-zero height is a transient one and fitting
    // against it lands a zoom level or two too far out. Wait for two frames at
    // the same height.
    const check = () => {
      const h = el.map.clientHeight;
      if (h > 0 && h === lastH) {
        sizeObserver?.disconnect();
        sizeObserver = null;
        fn();
        return;
      }
      lastH = h;
      requestAnimationFrame(check);
    };

    sizeObserver = new ResizeObserver(() => { lastH = -1; });
    sizeObserver.observe(el.map);
    requestAnimationFrame(check);
  }

  const CAN_HOVER = matchMedia("(hover: hover) and (pointer: fine)").matches;
  const HOVER_GAP = 15;

  /** Sits above the point, flipping below when there isn't room and clamping
   *  to the stage horizontally, so it is never clipped at an edge.
   *
   *  Takes a container point rather than a marker: property markers and land
   *  parcels both hover, and one implementation of "flip and clamp" is the
   *  point — two would drift apart at exactly the edges nobody tests. */
  function placeHoverCard(html, pt) {
    const node = el.hoverCard;
    if (!node) return;        // cached older index.html — degrade, don't break
    node.innerHTML = html;
    node.hidden = false;

    const stage = el.stage.getBoundingClientRect();
    const card = node.getBoundingClientRect();

    let top = pt.y - card.height - HOVER_GAP;
    if (top < 6) top = pt.y + HOVER_GAP + 12;             // flip below
    let left = pt.x - card.width / 2;
    left = Math.max(6, Math.min(left, stage.width - card.width - 6));

    node.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
  }

  function showHoverCard(prop, txns, psf, marker) {
    placeHoverCard(hoverCard(prop, txns, psf),
                   map.latLngToContainerPoint(marker.getLatLng()));
  }

  function hideHoverCard() {
    if (el.hoverCard) el.hoverCard.hidden = true;
  }

  /** The hover summary: the same numbers as the panel, minus the interaction.
   *  Built as a string because Leaflet tooltips take HTML, and rebuilt on each
   *  render so it always reflects the current period. */
  function hoverCard(prop, txns, psf) {
    const g = growth(txns);
    const series = monthlyMedians(txns);
    const shape = prop.source === "HDB" ? "mk--hdb" : "mk--ura";

    const growthLine = g
      ? `<span class="hc-growth is-${g.annual > 0 || g.total > 0 ? "up" : "down"}">
           ${pct(g.annual != null ? g.annual : g.total)}
           <span class="hc-growth-unit">${g.annual != null ? "p.a." : "total"}</span>
         </span>`
      : `<span class="hc-growth is-flat">—</span>`;

    return `<div class="hover-card">
      <div class="hc-head">
        <i class="mk ${shape}" style="background:${psfColour(psf)}"></i>
        <span class="hc-name">${escapeHtml(prop.name)}</span>
      </div>

      <div class="hc-hero">
        <span class="hc-psf">${psfText(psf)}</span>
        <span class="hc-psf-unit">${isRent() ? "psf/mo median" : "psf median"}</span>
        ${growthLine}
      </div>

      ${series.length > 1
        ? `<div class="hc-spark">${sparkline(series)}</div>`
        : `<div class="hc-spark hc-spark--empty">single period of data</div>`}

      <dl class="hc-stats">${seriesStats(prop, txns).map(([k, v]) =>
        `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("")}
      </dl>

      <p class="hc-hint">Click for full history</p>
    </div>`;
  }

  /** The three stats under the hero number, in whichever basis is showing.
   *
   *  One implementation so the hover card and the panel can't drift — they are
   *  meant to be the same numbers with and without the interaction. In rent
   *  mode "Transactions" would be a lie: the points are monthly or quarterly
   *  medians, and only HDB publishes the contract count behind them (§12.1). */
  function seriesStats(prop, points) {
    const latest = points.length
      ? monthLabel(points[points.length - 1].date) : "—";

    if (!isRent()) {
      const prices = points.map((t) => t.price).filter(Boolean);
      return [
        ["Transactions", num.format(points.length)],
        ["Median price", prices.length ? compactMoney(median(prices)) : "—"],
        ["Latest", latest],
      ];
    }

    const contracts = contractsOf(prop, points);
    return [
      [countLabel(prop), num.format(points.length)],
      ["Contracts", contracts != null
        ? num.format(contracts)
        : `<span class="stat-na">not published</span>`],
      ["Latest", latest],
    ];
  }

  /** What one point in the active series actually is. */
  function cadence(prop) {
    if (!isRent()) return "Monthly median";
    return prop.source === "HDB" ? "Monthly median rent" : "Quarterly median rent";
  }

  function markerIcon(prop, psf, showLabel) {
    const shape = prop.source === "HDB" ? "mk--hdb" : "mk--ura";
    const label = showLabel && psf != null
      ? `<span class="mk-label">${psfText(psf)}</span>` : "";
    // A compared marker carries its slot number as well as the slot colour, so
    // the pairing with the drawer never depends on colour alone.
    const compared = comparedIndex(prop.id) !== -1;
    const slot = compared ? slotOf(prop.id) : -1;
    const badge = !compared ? ""
      : `<span class="mk-badge" style="background:var(${CMP_COLOURS[slot]})"
             >${comparedIndex(prop.id) + 1}</span>`;
    return L.divIcon({
      className: "mk-wrap" + (prop.id === state.selectedId ? " is-selected" : "")
        + (compared ? " is-compared" : ""),
      html: `<span class="mk ${shape}" style="background:${psfColour(psf)}"></span>${badge}${label}`,
      iconSize: [24, 24],
      iconAnchor: [12, 12],
    });
  }

  function renderMarkers({ fit = false } = {}) {
    layer.clearLayers();
    state.markers.clear();

    const props = visibleProperties();
    const withCoords = props.filter((p) => p.lat != null && p.lng != null);
    const points = [];

    for (const prop of withCoords) {
      const txns = matchingTxns(prop);
      if (!txns.length) continue;                  // nothing transacted in range
      const psf = medianPsf(txns);

      const marker = L.marker([prop.lat, prop.lng], {
        icon: markerIcon(prop, psf, true),
        keyboard: true,
        title: `${prop.name} — ${psfText(psf)} psf`,
        riseOnHover: true,
      });
      marker.on("click", () =>
        state.compareMode ? addCompare(prop.id) : selectProperty(prop.id));
      // Hover only where hovering exists — on touch, a tap opens the full
      // panel and a hover card would just flash over it.
      if (CAN_HOVER) {
        marker.on("mouseover", () => showHoverCard(prop, txns, psf, marker));
        marker.on("mouseout", hideHoverCard);
      }
      marker.addTo(layer);
      state.markers.set(prop.id, marker);
      points.push([prop.lat, prop.lng]);
    }

    if (fit && points.length) {
      // Leaflet caches the container size at init; the top bar's height is not
      // final until its filter row has wrapped, and a stale (or zero) height
      // makes fitBounds solve for the minimum zoom — the whole world.
      const bounds = L.latLngBounds(points).pad(0.3);
      whenMapSized(() => {
        map.invalidateSize({ animate: false });
        map.fitBounds(bounds, { maxZoom: 17 });
      });
    }
    updateLabels();
    updateMeta(props, withCoords.length, points.length);
  }

  // Blocks on the same street sit metres apart, so at most zoom levels their
  // value labels would sit on top of each other. Keep a label only where it
  // doesn't collide with one already placed; the rest read via hover or click.
  function updateLabels() {
    const placed = [];
    for (const marker of state.markers.values()) {
      const node = marker.getElement();
      if (!node) continue;
      const pt = map.latLngToContainerPoint(marker.getLatLng());
      const clash = placed.some(
        (p) => Math.abs(p.x - pt.x) < 78 && Math.abs(p.y - pt.y) < 24);
      node.classList.toggle("no-label", clash);
      if (!clash) placed.push(pt);
    }
  }

  function updateMeta(props, geocoded, shown) {
    const [from, to] = rangeBounds();
    const total = props.reduce((n, p) => n + matchingTxns(p).length, 0);
    const missing = props.length - geocoded;
    const bits = [
      `${num.format(total)} ${basis().noun}`,
      `${shown} of ${state.properties.length} mapped`,
      `${monthLabel(from)} – ${monthLabel(to)}`,
    ];
    if (missing) bits.push(`${missing} without coordinates`);
    if (isRent()) {
      // ~18% of properties have no published rent and never will (§5.12).
      // They drop off the map in rent mode, so say how many and why rather
      // than letting the mapped count quietly fall.
      const noRent = props.filter((p) => !(p.rents || []).length).length;
      if (noRent) bits.push(`${noRent} with no published rent`);
    }
    if (state.generatedAt) bits.push(`updated ${state.generatedAt}`);
    el.meta.textContent = bits.join(" · ");

    // Say which filter emptied the map, rather than showing a blank one.
    if (shown === 0 && state.properties.length) {
      el.emptyNote.textContent = props.length === 0
        ? "No properties match these filters. Try clearing the type or model, "
          + "or lowering the lease minimum."
        : isRent()
          // Rents start in 2021 and URA's only in 2023, so an early period is
          // the likeliest reason a rent map is empty — name it first.
          ? "No published rent in this period. Rents start in 2021 (2023 for "
            + "private projects), so try a later or wider period."
          : "No transactions match these filters. Try widening the size, price or period.";
      el.emptyNote.hidden = false;
    } else {
      el.emptyNote.hidden = true;
    }
  }

  // ── compare ───────────────────────────────────────────────────────────

  const comparedIndex = (id) => state.compare.indexOf(id);

  function toggleCompare() {
    state.compareMode = !state.compareMode;
    el.compareToggle.classList.toggle("is-on", state.compareMode);
    el.compareToggle.setAttribute("aria-pressed", String(state.compareMode));
    el.compareBar.hidden = !state.compareMode;

    if (state.compareMode) {
      closePanel();                       // one detail view at a time
      el.compareSearch.focus();
    } else {
      hideResults();
    }
    renderCompare();
    renderMarkers();
    resizeMap();
  }

  /** The colour a property owns, stable for as long as it stays selected —
   *  so removing one never repaints the others.
   *
   *  The *number* is deliberately not this: it follows position, so the
   *  leftmost card is always #1. Number answers "where is it", colour answers
   *  "which is it", and both update together on the map badge. */
  const slotOf = (id) => state.slotOf.get(id) ?? 0;

  function addCompare(id) {
    if (comparedIndex(id) !== -1) return removeCompare(id);   // click again to drop
    if (state.compare.length >= COMPARE_MAX) {
      flashHint(`${COMPARE_MAX} of ${COMPARE_MAX} — remove one first`);
      return;
    }
    // Lowest free slot, so removing #1 and adding another reuses blue rather
    // than shuffling everyone else's colour along.
    const taken = new Set(state.slotOf.values());
    let slot = 0;
    while (taken.has(slot) && slot < COMPARE_MAX) slot++;
    state.slotOf.set(id, slot);
    state.compare.push(id);

    if (!state.compareMode) toggleCompare();
    else refreshCompare();
  }

  function removeCompare(id) {
    state.compare = state.compare.filter((x) => x !== id);
    state.slotOf.delete(id);
    refreshCompare();
  }

  function clearCompare() {
    state.compare = [];
    state.slotOf.clear();
    refreshCompare();
  }

  /** Move a property one place left or right in the display order. Only the
   *  order changes — each property keeps its slot colour and key, so the
   *  chart and the map markers don't recolour underneath the reader. */
  function moveCompare(id, delta) {
    const from = comparedIndex(id);
    const to = from + delta;
    if (from === -1 || to < 0 || to >= state.compare.length) return;
    const next = [...state.compare];
    [next[from], next[to]] = [next[to], next[from]];
    state.compare = next;
    refreshCompare();

    // Keep focus on the button the user just pressed, so a second nudge
    // doesn't need the mouse again.
    requestAnimationFrame(() => {
      const btn = el.compareSlots.querySelector(
        `[data-move="${id}"][data-dir="${delta}"]`);
      if (btn && !btn.disabled) btn.focus();
    });
  }

  /** Move a property to an absolute position — what a drop needs. */
  function moveCompareTo(id, index) {
    const from = comparedIndex(id);
    if (from === -1 || index < 0 || index >= state.compare.length || from === index) return;
    const next = [...state.compare];
    next.splice(index, 0, ...next.splice(from, 1));
    state.compare = next;
    refreshCompare();
  }

  /** HTML5 drag on the columns. The arrow buttons stay: drag is unavailable
   *  on touch and awkward by keyboard, so it's the shortcut, not the only way. */
  function wireColumnDrag() {
    let draggingId = null;

    for (const col of el.compareBody.querySelectorAll(".cmp-col")) {
      col.addEventListener("dragstart", (e) => {
        draggingId = col.dataset.id;
        col.classList.add("is-dragging");
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", draggingId);   // Firefox needs data set
      });

      col.addEventListener("dragend", () => {
        draggingId = null;
        for (const c of el.compareBody.querySelectorAll(".cmp-col")) {
          c.classList.remove("is-dragging", "is-drop-target");
        }
      });

      col.addEventListener("dragover", (e) => {
        if (!draggingId || col.dataset.id === draggingId) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        col.classList.add("is-drop-target");
      });

      col.addEventListener("dragleave", () => col.classList.remove("is-drop-target"));

      col.addEventListener("drop", (e) => {
        e.preventDefault();
        const id = draggingId || e.dataTransfer.getData("text/plain");
        col.classList.remove("is-drop-target");
        if (id) moveCompareTo(id, [...el.compareBody.children].indexOf(col));
      });
    }
  }

  function refreshCompare() {
    renderCompare();
    renderMarkers();
    resizeMap();
  }

  let hintTimer = null;
  function flashHint(message) {
    el.compareHint.textContent = message;
    el.compareHint.classList.add("is-warn");
    clearTimeout(hintTimer);
    hintTimer = setTimeout(() => {
      el.compareHint.classList.remove("is-warn");
      updateCompareHint();
    }, 2200);
  }

  function updateCompareHint() {
    el.compareHint.textContent = `${state.compare.length} of ${COMPARE_MAX}`;
  }

  /** The drawer changes the map's height, so Leaflet has to be told. */
  function resizeMap() {
    if (!map) return;
    requestAnimationFrame(() => {
      map.invalidateSize({ animate: false });
      updateLabels();
    });
  }

  const comparedProps = () =>
    state.compare.map((id) => state.properties.find((p) => p.id === id)).filter(Boolean);

  function renderCompare() {
    updateCompareHint();
    renderCompareSlots();

    const n = state.compare.length;
    el.compareCount.textContent = String(n);
    el.compareCount.hidden = n === 0;
    el.comparePanel.hidden = !(state.compareMode && n > 0);

    if (el.comparePanel.hidden) {
      if (state.cmpChart) { state.cmpChart.destroy(); state.cmpChart = null; }
      return;
    }

    const [from, to] = rangeBounds();
    const active = activeFilterCount();
    el.cmpScope.textContent =
      ` · ${monthLabel(from)} – ${monthLabel(to)}` +
      (active ? ` · ${active} filter${active === 1 ? "" : "s"} applied` : "");

    el.compareBody.innerHTML = comparedProps()
      .map((prop, i) => compareColumn(prop, i)).join("");
    for (const btn of el.compareBody.querySelectorAll("[data-drop]")) {
      btn.addEventListener("click", () => removeCompare(btn.dataset.drop));
    }
    for (const btn of el.compareBody.querySelectorAll("[data-move]")) {
      btn.addEventListener("click", () => moveCompare(btn.dataset.move, +btn.dataset.dir));
    }
    wireColumnDrag();
    drawCompareChart();
  }

  function compareColumn(prop, i) {
    const s = slotOf(prop.id);
    const last = state.compare.length - 1;
    const moves = `
      <button type="button" class="cmp-move" data-move="${prop.id}" data-dir="-1"
              ${i === 0 ? "disabled" : ""} title="Move left"
              aria-label="Move ${escapeHtml(prop.name)} left">‹</button>
      <button type="button" class="cmp-move" data-move="${prop.id}" data-dir="1"
              ${i === last ? "disabled" : ""} title="Move right"
              aria-label="Move ${escapeHtml(prop.name)} right">›</button>`;
    const txns = matchingTxns(prop);
    const g = growth(txns);
    const l = lease(prop);
    const shape = prop.source === "HDB" ? "mk--hdb" : "mk--ura";

    // A compared property filtered out of view keeps its slot and says so —
    // dropping it would silently undo the user's selection mid-adjustment.
    if (!txns.length) {
      return `<article class="cmp-col" draggable="true" data-id="${prop.id}"
               style="--slot:var(${CMP_COLOURS[s]})">
        <header class="cmp-col-head">
          <span class="cmp-key">${i + 1}</span>
          <span class="cmp-name">${escapeHtml(prop.name)}</span>
          <span class="cmp-moves">${moves}</span>
          <button type="button" class="cmp-drop" data-drop="${prop.id}"
                  aria-label="Remove ${escapeHtml(prop.name)}">&times;</button>
        </header>
        <p class="cmp-empty">${isRent()
          ? "No published rent for this property in the selected period."
          : "No transactions match the current filters."}</p>
      </article>`;
    }

    // Both read the sale series whichever basis is showing: a price phase is
    // about prices, and a yield is the ratio between the two bases.
    const ph = phase(saleTxns(prop));
    const y = rentalYield(prop);

    const [countRow, depthRow] = seriesStats(prop, txns);

    const rows = [
      [isRent() ? "Median rent psf" : "Median psf", psfText(medianPsf(txns))],
      ["Growth", g ? `${pct(g.annual != null ? g.annual : g.total)}` +
        `<span class="cmp-sub">${g.annual != null ? "per year" : "over period"}</span>` : "—"],
      // Same two metrics as the panel, on the same period — the whole point of
      // Compare is that nothing is computed differently here.
      ["Phase", ph
        ? `<span class="cmp-phase is-${ph.key}">${ph.label}</span>` +
          `<span class="cmp-sub">${pct(ph.annual)} a year fitted</span>`
        : `—<span class="cmp-sub">too few months</span>`],
      ["Gross yield", y
        ? `${(y.value * 100).toFixed(2)}%<span class="cmp-sub">` +
          `${y.rentPsf.toFixed(2)} psf/mo rent</span>`
        : `—<span class="cmp-sub">no rent published</span>`],
      countRow,
      depthRow,
      ["Latest", monthLabel(txns[txns.length - 1].date)],
      ["Type", escapeHtml([prop.type, prop.model].filter(Boolean)
        .filter((v, k, a) => a.indexOf(v) === k).join(" · "))],
      ["Tenure", escapeHtml(l.label || "—")],
      [prop.source === "HDB" ? "Completed" : "TOP", prop.top_year || "—"],
      ["Lease left", l.yearsLeft != null
        ? `${Math.floor(l.yearsLeft)} yrs<span class="cmp-sub">to ${l.expiry}</span>` : "—"],
    ];

    return `<article class="cmp-col" draggable="true" data-id="${prop.id}"
             style="--slot:var(${CMP_COLOURS[s]})">
      <header class="cmp-col-head">
        <span class="cmp-key">${i + 1}</span>
        <i class="mk ${shape}" style="background:var(${CMP_COLOURS[s]})" aria-hidden="true"></i>
        <span class="cmp-name" title="${escapeHtml(prop.name)}">${escapeHtml(prop.name)}</span>
        <span class="cmp-moves">${moves}</span>
        <button type="button" class="cmp-drop" data-drop="${prop.id}"
                aria-label="Remove ${escapeHtml(prop.name)}">&times;</button>
      </header>
      <p class="cmp-addr">${escapeHtml(prop.address || prop.district_town || "")}</p>
      <dl class="cmp-rows">${rows.map(([k, v]) =>
        `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl>
    </article>`;
  }

  function renderCompareSlots() {
    if (!state.compare.length) {
      el.compareSlots.innerHTML =
        `<span class="slots-empty">Click a marker, or search above</span>`;
      return;
    }
    const last = state.compare.length - 1;
    el.compareSlots.innerHTML = comparedProps().map((prop, i) => {
      const s = slotOf(prop.id);
      return `<span class="slot" style="--slot:var(${CMP_COLOURS[s]})">
        <button type="button" class="slot-move" data-move="${prop.id}" data-dir="-1"
                ${i === 0 ? "disabled" : ""}
                aria-label="Move ${escapeHtml(prop.name)} left"
                title="Move left">‹</button>
        <span class="cmp-key">${i + 1}</span>${escapeHtml(prop.name)}
        <button type="button" class="slot-move" data-move="${prop.id}" data-dir="1"
                ${i === last ? "disabled" : ""}
                aria-label="Move ${escapeHtml(prop.name)} right"
                title="Move right">›</button>
        <button type="button" class="slot-x" data-drop="${prop.id}"
                aria-label="Remove ${escapeHtml(prop.name)}">&times;</button>
      </span>`;
    }).join("");

    for (const btn of el.compareSlots.querySelectorAll("[data-drop]")) {
      btn.addEventListener("click", () => removeCompare(btn.dataset.drop));
    }
    for (const btn of el.compareSlots.querySelectorAll("[data-move]")) {
      btn.addEventListener("click", () => moveCompare(btn.dataset.move, +btn.dataset.dir));
    }
  }

  /** One chart, up to three series — overlaying them is the whole point;
   *  three separate charts would leave the reader comparing axes. */
  function drawCompareChart() {
    const canvas = $("cmpChart");
    if (!canvas) return;
    if (state.cmpChart) { state.cmpChart.destroy(); state.cmpChart = null; }

    const series = comparedProps().map((prop) => ({
      prop, slot: slotOf(prop.id),
      points: new Map(monthlyMedians(matchingTxns(prop))),
    }));
    const months = [...new Set(series.flatMap((s) => [...s.points.keys()]))].sort();
    if (!months.length) return;

    // In growth mode each line is rebased to its own first month *inside the
    // selected period*, so properties at very different price levels can be
    // compared on one axis — which is the point of the mode. Indexing to a
    // common base is also the only honest way to put them on one scale; two
    // y-axes would invent a correlation that isn't in the data.
    const growthMode = state.measure === "growth";
    for (const s of series) {
      const firstMonth = months.find((m) => s.points.has(m));
      s.base = firstMonth != null ? s.points.get(firstMonth) : null;
      s.baseMonth = firstMonth;
    }

    const valueAt = (s, m) => {
      if (!s.points.has(m)) return null;
      const v = s.points.get(m);
      if (!growthMode) return Math.round(v);
      if (!s.base) return null;
      return +(((v / s.base) - 1) * 100).toFixed(1);
    };

    // Bases can differ when one property has no sale in the opening months —
    // say so rather than let the reader assume a shared starting line.
    const bases = [...new Set(series.map((s) => s.baseMonth).filter(Boolean))];
    el.cmpChartTitle.textContent = growthMode
      ? basis().growthTitle : basis().chartTitle;
    el.cmpChartSub.textContent = growthMode
      ? (bases.length === 1
          ? `Change since ${monthLabel(bases[0])}, each line from its own first month`
          : "Change since each property's first month in the selected period")
      : `${isRent() ? "Median rent" : "Monthly median"}, one line per property`;

    const grid = cssVar("--gridline");
    const muted = cssVar("--text-muted");
    const surface = cssVar("--surface-1");

    state.cmpChart = new Chart(canvas.getContext("2d"), {
      type: "line",
      data: {
        labels: months,
        datasets: series.map((s) => {
          const colour = cssVar(CMP_COLOURS[s.slot]);
          return {
            label: s.prop.name,
            data: months.map((m) => valueAt(s, m)),
            borderColor: colour,
            backgroundColor: colour,
            borderWidth: 2,
            tension: 0.25,
            spanGaps: true,          // months with no sale are gaps, not zeroes
            pointRadius: months.length > 40 ? 0 : 3,
            pointHoverRadius: 7,
            pointHitRadius: 14,
            pointBackgroundColor: surface,
            pointBorderColor: colour,
            pointBorderWidth: 2,
          };
        }),
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: "index", intersect: false },
        plugins: {
          legend: {
            display: true,
            position: "bottom",
            labels: {
              color: cssVar("--text-secondary"),
              boxWidth: 10, boxHeight: 10, usePointStyle: true,
              pointStyle: "circle", font: { size: 11 },
            },
          },
          tooltip: {
            backgroundColor: surface,
            titleColor: cssVar("--text-primary"),
            bodyColor: cssVar("--text-secondary"),
            borderColor: grid,
            borderWidth: 1,
            padding: 9,
            callbacks: {
              title: (items) => monthLabel(items[0].label),
              label: (item) => {
                if (!growthMode) return `${item.dataset.label}: ${psfText(item.parsed.y)}`;
                const s = series[item.datasetIndex];
                const month = months[item.dataIndex];
                const raw = s.points.get(month);
                if (raw == null || s.base == null) return `${item.dataset.label}: no sale`;
                const g = growthAt(s.base, raw, s.baseMonth, month);
                return `${item.dataset.label}: ${pct(g.cum)}`
                  + (g.annual != null ? ` · ${pct(g.annual)} p.a.` : "")
                  + ` · ${psfText(raw)}`;
              },
            },
          },
        },
        scales: {
          x: {
            grid: { display: false },
            border: { color: grid },
            ticks: {
              color: muted, font: { size: 10 }, maxRotation: 0, autoSkipPadding: 20,
              callback(v, i) { return shortMonth(this.getLabelForValue(i)); },
            },
          },
          y: {
            grid: {
              drawTicks: false,
              // The baseline is the reference the whole mode hangs on, so it
              // gets a stronger hairline than the rest of the grid.
              color: (ctx) => (growthMode && ctx.tick.value === 0
                ? cssVar("--baseline") : grid),
            },
            border: { display: false },
            ticks: {
              color: muted, font: { size: 10 }, padding: 6, maxTicksLimit: 5,
              callback: (v) => (growthMode
                ? (v > 0 ? "+" : "") + v + "%"
                : psfText(v)),
            },
          },
        },
      },
    });
  }

  /** Both chart toggles set the same preference and re-sync whichever chip
   *  group is currently on screen. */
  function setMeasure(measure) {
    state.measure = measure;
    for (const group of [el.cmpModeChips, document.getElementById("panelModeChips")]) {
      if (!group) continue;
      for (const chip of group.querySelectorAll(".chip")) {
        const on = chip.dataset.cmpmode === measure;
        chip.classList.toggle("is-on", on);
        chip.setAttribute("aria-pressed", String(on));
      }
    }
    // renderPanel, not drawChart: the heading and its chips are part of the
    // panel template, so redrawing only the canvas leaves the title lying.
    if (state.selectedId) renderPanel();
    if (!el.comparePanel.hidden) drawCompareChart();
  }

  // ── compare search ────────────────────────────────────────────────────

  let results = [];
  let highlight = -1;

  /** Accent-insensitive comparison key.
   *
   *  Fixing the decoder (§5.20) put real diacritics into the data for the
   *  first time — VERDÉ JOO CHIAT, where there had been a replacement
   *  character. Matching on the raw string then means the only people who can
   *  find it are the ones who type É, so both sides are folded. Decompose and
   *  drop the combining marks rather than listing substitutions: it covers
   *  every accent URA might send next, not just this one. */
  const fold = (s) => (s || "").normalize("NFD")
    .replace(/\p{Diacritic}/gu, "").toLowerCase();

  function searchProperties(query) {
    const q = fold(query.trim());
    if (!q) return [];
    // Name first, then address, so typing a condo name doesn't bury it under
    // every block on the same street.
    const byName = [], byAddress = [];
    for (const p of state.properties) {
      if (comparedIndex(p.id) !== -1) continue;            // already chosen
      if (fold(p.name).includes(q)) byName.push(p);
      else if (fold(p.address).includes(q)) byAddress.push(p);
    }
    return [...byName, ...byAddress].slice(0, 8);
  }

  function onSearchInput() {
    results = searchProperties(el.compareSearch.value);
    highlight = results.length ? 0 : -1;
    renderResults();
  }

  function renderResults() {
    if (!results.length) return hideResults();
    el.compareResults.innerHTML = results.map((p, i) => `
      <li role="option" id="cmp-opt-${i}" data-id="${p.id}"
          class="combo-item${i === highlight ? " is-active" : ""}"
          aria-selected="${i === highlight}">
        <i class="mk ${p.source === "HDB" ? "mk--hdb" : "mk--ura"}"
           style="background:${psfColour(medianPsf(matchingTxns(p)))}" aria-hidden="true"></i>
        <span class="combo-name">${escapeHtml(p.name)}</span>
        <span class="combo-meta">${escapeHtml([p.model, p.district_town]
          .filter(Boolean).join(" · "))}</span>
      </li>`).join("");
    el.compareResults.hidden = false;
    el.compareSearch.setAttribute("aria-expanded", "true");
    el.compareSearch.setAttribute("aria-activedescendant",
      highlight >= 0 ? `cmp-opt-${highlight}` : "");

    for (const li of el.compareResults.querySelectorAll(".combo-item")) {
      li.addEventListener("mousedown", (e) => {   // before blur closes the list
        e.preventDefault();
        pickResult(li.dataset.id);
      });
    }
  }

  function hideResults() {
    el.compareResults.hidden = true;
    el.compareResults.innerHTML = "";
    el.compareSearch.setAttribute("aria-expanded", "false");
    el.compareSearch.removeAttribute("aria-activedescendant");
    results = [];
    highlight = -1;
  }

  function pickResult(id) {
    addCompare(id);
    el.compareSearch.value = "";
    hideResults();
    const prop = state.properties.find((p) => p.id === id);
    if (prop && prop.lat != null) map.panTo([prop.lat, prop.lng], { animate: true });
  }

  function onSearchKey(e) {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (!results.length) return;
      e.preventDefault();
      highlight = (highlight + (e.key === "ArrowDown" ? 1 : -1) + results.length)
        % results.length;
      renderResults();
    } else if (e.key === "Enter") {
      if (highlight >= 0 && results[highlight]) {
        e.preventDefault();
        pickResult(results[highlight].id);
      }
    } else if (e.key === "Escape") {
      hideResults();
    }
  }

  // ── master plan land use ──────────────────────────────────────────────

  let landLayer, landGeo = null;

  /** Residential is the ground, not one of the categories.
   *
   *  It is 82% of parcels in these areas, and the map's whole subject is
   *  residential property — so painting it as one of six competing hues would
   *  spend the palette's scarcest resource on its least informative class.
   *  Drawn as a quiet tint the basemap reads through, which also keeps most of
   *  the map's streets legible while the layer is on. The six exception
   *  buckets are near-opaque because the measurement said so: composited at
   *  40% over the basemap, the worst pair of any six-colour set falls to
   *  ΔE 9.7 against a hard floor of 15 — a translucent wash of this many
   *  categories is not a readable encoding at any hue. */
  const LU_GROUND = "homes";
  const LU_GROUND_OPACITY = 0.34;
  const LU_FILL_OPACITY = 0.82;

  const luColour = (bucket) => cssVar(`--lu-${bucket}`) || cssVar("--lu-other");

  function luStyle(feature) {
    const bucket = feature.properties.b;
    const ground = bucket === LU_GROUND;
    return {
      fillColor: luColour(bucket),
      fillOpacity: ground ? LU_GROUND_OPACITY : LU_FILL_OPACITY,
      // A hairline in the surface colour separates two parcels of the same
      // use, which would otherwise merge into one shapeless blob. The ground
      // gets none: 5,000 landed lots' worth of hairlines is a grid, not a map.
      color: cssVar("--surface-1"),
      weight: ground ? 0 : 0.5,
      opacity: ground ? 0 : 0.45,
      interactive: true,
    };
  }

  /** Gross plot ratio, or the plan's shorthand where it isn't a number. */
  function gprHtml(gpr, codes) {
    if (!gpr) return "";
    const decoded = codes[gpr];
    if (decoded) return `<p class="lu-gpr">${escapeHtml(decoded)}</p>`;
    if (!Number.isFinite(Number(gpr))) {
      return `<p class="lu-gpr">Plot ratio <b>${escapeHtml(gpr)}</b></p>`;
    }
    return `<p class="lu-gpr">Plot ratio <b>${escapeHtml(gpr)}</b>
      <span class="lu-note">— floor area allowed per unit of land</span></p>`;
  }

  /** The exact land use, never just the bucket. The six buckets are a drawing
   *  decision made to keep the palette readable; the plan's own wording is
   *  what the reader actually came for, so it leads. */
  function landCard(props) {
    const codes = (state.land && state.land.gpr_codes) || {};
    const labels = luLabels();
    return `<div class="hover-card">
      <div class="lu-head">
        <i class="lu-swatch" style="background:${luColour(props.b)}" aria-hidden="true"></i>
        <span class="lu-bucket">${escapeHtml(labels[props.b] || "Land use")}</span>
      </div>
      <p class="lu-use">${escapeHtml(props.lu || "Not stated")}</p>
      ${gprHtml(props.gpr, codes)}
      <p class="lu-note">URA Master Plan 2025 · zoning, not what is built today</p>
    </div>`;
  }

  function luLabels() {
    const out = {};
    for (const row of (state.land && state.land.legend) || []) out[row.key] = row.label;
    return out;
  }

  function toggleLand() {
    if (state.landPending) return;
    if (!state.land) return loadLand();       // fetch, then turn on
    setLand(!state.showLand);
  }

  function setLand(on) {
    state.showLand = on;
    el.landToggle.classList.toggle("is-on", on);
    el.landToggle.setAttribute("aria-pressed", String(on));
    if (el.legendLand) el.legendLand.hidden = !on;
    renderLand();
  }

  async function loadLand() {
    state.landPending = true;
    el.landToggle.classList.add("is-busy");
    el.landToggle.disabled = true;
    try {
      const res = await fetch("masterplan.json", { cache: "force-cache" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      state.land = await res.json();
      renderLandLegend();
      setLand(true);
    } catch (err) {
      // A missing or broken overlay costs the map nothing else — drop the
      // control rather than leaving a button that can only fail.
      console.warn("no masterplan.json — land-use layer disabled", err);
      el.landToggle.hidden = true;
    } finally {
      state.landPending = false;
      el.landToggle.classList.remove("is-busy");
      el.landToggle.disabled = false;
    }
  }

  function renderLand() {
    landLayer.clearLayers();
    landGeo = null;
    if (!state.showLand || !state.land) return;

    // Canvas, not SVG: 6,000-odd parcels as DOM nodes stalls the whole map on
    // a phone, and these are fills with no per-parcel interaction beyond a
    // hover. Rebuilt on toggle so a dark-mode switch re-reads the colours.
    landGeo = L.geoJSON(
      { type: "FeatureCollection", features: state.land.features },
      { style: luStyle, renderer: L.canvas({ padding: 0.3 }) },
    );

    landGeo.on("mouseover", (e) => {
      if (!CAN_HOVER) return;
      placeHoverCard(landCard(e.layer.feature.properties), e.containerPoint);
    });
    landGeo.on("mouseout", hideHoverCard);
    landGeo.addTo(landLayer);
  }

  /** Only the buckets actually present, so the legend describes this map
   *  rather than the plan's full vocabulary. */
  function renderLandLegend() {
    if (!el.legendLu || !state.land) return;
    const counts = state.land.counts || {};
    el.legendLu.innerHTML = (state.land.legend || [])
      .filter((row) => counts[row.key])
      .map((row) => `<span class="legend-lu-row"
          title="${counts[row.key]} parcel${counts[row.key] === 1 ? "" : "s"}">
          <i class="legend-lu-sw" style="background:${luColour(row.key)}"
             aria-hidden="true"></i><span>${escapeHtml(row.label)}</span></span>`)
      .join("");
  }

  // ── what's new ────────────────────────────────────────────────────────

  /** The updates feed: transactions that appeared in the data since earlier
   *  refreshes, read from updates.json.
   *
   *  **Scoped by the global filters, and refreshed from
   *  refreshDetailViews().** The question it answers is "what arrived, among
   *  the stock I'm shortlisting" — a reader filtered to 5-room flats over
   *  1,200 sqft does not want this week's condo caveats. Two time axes meet
   *  here and they are not the same: the panel's own range chips scope by
   *  *arrival* (which refresh brought the row), the period slider by
   *  *transaction date*. Both apply.
   *
   *  That crossing is why the filtered count is always stated. Narrow the
   *  period and this panel can legitimately empty out while the badge still
   *  reads 409 — so the hidden count and the active-filter count are printed
   *  rather than left for the reader to infer, and the empty state names the
   *  filters as the cause instead of blaming a quiet week. The badge itself
   *  stays unfiltered on purpose: it reports what the refresh brought in, not
   *  what the current filters select, and a badge that moved while you dragged
   *  a slider would stop reading as a notification. §13.10.
   *
   *  `state.basis` is the one control that must NOT reach this panel: every
   *  psf here is a sale psf, so each call passes `"sale"` explicitly. Rent
   *  mode would otherwise reformat the whole feed to two decimals, and the
   *  size and price filters — which do not exist on a rent point — are
   *  skipped in rent mode exactly as matchingTxns() skips them.
   *
   *  The feed also separates genuinely new sales from coverage backfill,
   *  because the ingest does: see `Store.export_updates`. Four thousand
   *  Geylang transactions arriving the week that area joined the watchlist is
   *  not a market event, and reporting it as one would be a lie told in a
   *  big font. */

  // Beyond this, a sale is far enough from its own building's recent median
  // to be worth the reader's eye. Flagged, never hidden.
  const NEWS_OUTLIER = 10;

  const shiftDays = (iso, delta) => {
    const d = new Date(iso + "T00:00:00Z");
    d.setUTCDate(d.getUTCDate() + delta);
    return d.toISOString().slice(0, 10);
  };

  /** URA districts are numbers, HDB towns are names — one column, two
   *  namespaces, so each is labelled in its own terms (§5.9). */
  const areaLabel = (t) => (t.source === "URA"
    ? (t.area ? "D" + t.area : (t.segment || "—"))
    : (t.area || "—"));

  function setNews(on) {
    if (on) {
      closePanel();                            // one detail view at a time
      if (state.compareMode) toggleCompare();
    }
    state.newsOpen = on;
    el.newsToggle.classList.toggle("is-on", on);
    el.newsToggle.setAttribute("aria-pressed", String(on));
    el.newsPanel.hidden = !on;
    el.scrim.hidden = !on;
    if (on) renderNews();
    resizeMap();
  }

  /** Which refresh batches are in scope, newest first. "latest" is the newest
   *  refresh on its own; a number is that many days back from it. Anchored to
   *  the newest batch rather than to today, for the same reason the period
   *  presets are — the data lags reality, so "30 days" from today would show
   *  an empty panel the moment a weekly run slipped. */
  function newsScopeDates() {
    const batches = state.news?.batches || [];
    if (!batches.length) return [];
    if (state.newsRange === "latest") return [batches[0].date];
    const floor = shiftDays(batches[0].date, -Number(state.newsRange));
    return batches.filter((b) => b.date >= floor).map((b) => b.date);
  }

  /** Does a feed row survive the *global* filters? The panel's own range and
   *  source chips are applied by newsInScope(); this is the map's filter set.
   *
   *  Property-level filters need the property, so they are read off the
   *  matching marker. A feed row with no property in data.json can only be
   *  judged on what the row itself carries, so it is judged on source alone
   *  rather than hidden for facts we don't have — the same reasoning that
   *  lets an unknown lease pass any minimum. */
  function newsPassesFilters(t, prop) {
    if (prop) {
      if (!passesProperty(prop)) return false;
    } else if (state.source !== "ALL" && t.source !== state.source) {
      return false;
    }

    const [from, to] = rangeBounds();
    if (t.date < from || t.date > to) return false;

    // Disabled in rent mode, where they narrow nothing and are not counted as
    // active filters either.
    if (!isRent()) {
      const { minSqft, maxSqft, minPrice, maxPrice } = state;
      if (minPrice != null && !(t.price >= minPrice)) return false;
      if (maxPrice != null && !(t.price <= maxPrice)) return false;
      if (minSqft != null || maxSqft != null) {
        // No area means no way to satisfy a size bound, as on the map.
        if (t.sqft == null) return false;
        if (minSqft != null && t.sqft < minSqft) return false;
        if (maxSqft != null && t.sqft > maxSqft) return false;
      }
      // The feed carries the band verbatim, so it reads exactly as on the map.
      if (!passesStorey(t.storey)) return false;
    }
    return true;
  }

  /** id → property, built once per render. The feed itemises a year of sales
   *  (3,166 rows today) and every one needs its property for the filters
   *  above, so a linear scan per row would be ~6M comparisons. */
  const propIndex = () => new Map(state.properties.map((p) => [p.id, p]));

  /** Feed rows under the panel's own chips, before the global filters. */
  function newsInScope() {
    const dates = new Set(newsScopeDates());
    const src = state.newsSource;
    return (state.news?.fresh || []).filter((t) =>
      dates.has(t.seen) && (src === "ALL" || t.source === src));
  }

  /** New sales in scope, grouped by property.
   *
   *  Grouped because one launch is one story: Thomson Reserve put 822 units
   *  into a single week, and ungrouped it would have pushed every other sale
   *  in that refresh off the screen. */
  function newsGroups(rows, index) {
    const by = new Map();
    for (const t of rows) {
      let g = by.get(t.id);
      if (!g) {
        by.set(t.id, g = {
          id: t.id, name: t.name, source: t.source, model: t.model,
          area: areaLabel(t), txns: [],
        });
      }
      g.txns.push(t);
    }
    for (const g of by.values()) {
      g.txns.sort((a, b) => b.date.localeCompare(a.date) || b.psf - a.psf);
      g.psf = median(g.txns.map((t) => t.psf).filter((v) => v != null));
      const vs = g.txns.map((t) => t.vs_median).filter((v) => v != null);
      g.vs = vs.length ? median(vs) : null;
      g.newest = g.txns[0].date;
      g.oldest = g.txns[g.txns.length - 1].date;
      g.onMap = index.has(g.id);
    }
    // Most sales first — a block of activity is the week's story. Ties go to
    // the most recent sale.
    return [...by.values()].sort((a, b) =>
      b.txns.length - a.txns.length || b.newest.localeCompare(a.newest));
  }

  const vsClass = (v) => (v == null ? ""
    : v >= NEWS_OUTLIER ? " is-up" : v <= -NEWS_OUTLIER ? " is-down" : "");

  const vsText = (v) => (v == null ? "—" : (v > 0 ? "+" : "") + v.toFixed(1) + "%");

  function renderNews() {
    if (!state.news || !el.newsBody) return;
    const batches = state.news.batches || [];
    const scope = newsScopeDates();
    const inScope = batches.filter((b) => scope.includes(b.date));
    const index = propIndex();
    const scoped = newsInScope();
    const kept = scoped.filter((t) => newsPassesFilters(t, index.get(t.id)));
    const hidden = scoped.length - kept.length;
    const groups = newsGroups(kept, index);
    // When the filters hide the lot, the table's empty state says so in full;
    // printing the note as well states it twice in two voices.
    const allHidden = hidden > 0 && hidden === scoped.length;
    const sales = groups.reduce((n, g) => n + g.txns.length, 0);
    const backfill = newsBackfillCount(inScope);

    el.newsScope.textContent = scope.length
      ? (scope.length === 1
        ? ` · refreshed ${monthDay(scope[0])}`
        : ` · ${scope.length} refreshes to ${monthDay(scope[0])}`)
      : "";

    el.newsBody.innerHTML = `
      ${newsStatsHtml(sales, groups, inScope)}
      ${allHidden ? "" : newsFilterHtml(hidden, scoped.length)}
      ${backfill ? newsBackfillHtml(inScope, backfill) : ""}
      ${newsCadenceHtml(batches)}
      ${newsTableHtml(groups, sales, hidden, scoped.length)}`;

    for (const row of el.newsBody.querySelectorAll("[data-newsid]")) {
      row.addEventListener("click", () => {
        const id = row.dataset.newsid;
        if (state.newsExpanded.has(id)) state.newsExpanded.delete(id);
        else state.newsExpanded.add(id);
        renderNews();
      });
    }
    for (const link of el.newsBody.querySelectorAll("[data-newsgo]")) {
      link.addEventListener("click", (e) => {
        e.stopPropagation();
        const id = link.dataset.newsgo;
        setNews(false);
        selectProperty(id);
      });
    }
  }

  const monthDay = (iso) => {
    const [, m, d] = iso.split("-");
    return +d + " " + ["Jan", "Feb", "Mar", "Apr", "May", "Jun",
      "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][+m - 1];
  };

  function newsStatsHtml(sales, groups, inScope) {
    const psfs = [];
    const ups = [];
    for (const g of groups) {
      for (const t of g.txns) {
        if (t.psf != null) psfs.push(t.psf);
        if (t.vs_median != null) ups.push(t.vs_median);
      }
    }
    const flagged = groups.filter((g) => vsClass(g.vs)).length;
    const cells = [
      [sales ? num.format(sales) : "0", sales === 1 ? "new sale" : "new sales"],
      [num.format(groups.length), groups.length === 1 ? "property" : "properties"],
      [psfs.length ? psfText(median(psfs), "sale") : "—", "median psf"],
      [ups.length ? vsText(median(ups)) : "—", "vs own 6-mo median"],
    ];
    return `<div class="news-stats">${cells.map(([v, k]) => `
      <div class="news-stat"><span class="news-stat-v">${v}</span>
      <span class="news-stat-k">${k}</span></div>`).join("")}
      ${flagged ? `<p class="news-flagnote">${flagged} ${flagged === 1
        ? "property moved" : "properties moved"} more than ${NEWS_OUTLIER}% against
        ${flagged === 1 ? "its" : "their"} own recent median.</p>` : ""}</div>`;
  }

  /** What the filters are doing to this feed, in the panel rather than left
   *  to be inferred. Printed whenever a filter is active — including when it
   *  hides nothing, because "409 of 409" is the answer to "is this everything?"
   *  and silence is not. */
  function newsFilterHtml(hidden, total) {
    const n = activeFilterCount();
    if (!n || !total) return "";
    const filters = `${n} active filter${n === 1 ? "" : "s"}`;
    return hidden
      ? `<p class="news-filtered"><strong>${num.format(hidden)} of
          ${num.format(total)}</strong> new ${total === 1 ? "sale" : "sales"} in this
          window ${hidden === 1 ? "is" : "are"} hidden by your ${filters}. Clear them
          in Filters to see the rest.</p>`
      : `<p class="news-filtered">All ${num.format(total)}
          new ${total === 1 ? "sale" : "sales"} in this window match your
          ${filters}.</p>`;
  }

  /** Coverage, stated as coverage. A watchlist addition backfills years of
   *  history in one batch; calling that "new" would read as a market event,
   *  so it is counted separately and named for what it is. */
  /** Backfill in scope, under the panel's own source chip.
   *
   *  `backfill_of` is per source for exactly this reason: counted from the
   *  batch totals instead, the note offered "D14, D15" as the explanation
   *  while the reader had HDB selected. Only the named areas are summed, so
   *  this is the backfill the note can actually account for. */
  function newsBackfillCount(inScope) {
    const src = state.newsSource;
    let n = 0;
    for (const b of inScope) {
      for (const a of b.backfill_of || []) {
        if (src === "ALL" || a.source === src) n += a.n;
      }
    }
    return n;
  }

  function newsBackfillHtml(inScope, backfill) {
    const src = state.newsSource;
    const areas = new Map();
    for (const b of inScope) {
      for (const a of b.backfill_of || []) {
        if (src !== "ALL" && a.source !== src) continue;
        areas.set(a.area, (areas.get(a.area) || 0) + a.n);
      }
    }
    const named = [...areas.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3)
      .map(([a, n]) => `${escapeHtml(/^\d+$/.test(a) ? "D" + a : a)} (${num.format(n)})`)
      .join(", ");
    return `<p class="news-note">
      <strong>${num.format(backfill)} older transactions</strong> also arrived in
      ${inScope.length === 1 ? "this refresh" : "these refreshes"} — history for
      ${named || "newly watched areas"}, added when the area joined the watchlist.
      That is new coverage, not new market activity, so it is kept out of the
      figures above.${activeFilterCount() ? " It comes from the refresh totals "
        + "rather than the itemised sales, so your filters do not narrow it."
        : ""}</p>`;
  }

  /** Fresh sales per refresh, so the cadence is visible and a quiet week
   *  reads as a quiet week rather than a broken pipeline. */
  function newsCadenceHtml(batches) {
    const recent = batches.slice(0, 14).reverse();
    if (recent.length < 2) return "";
    const peak = Math.max(...recent.map((b) => b.fresh), 1);
    const scope = new Set(newsScopeDates());
    const bars = recent.map((b) => {
      const h = Math.max(2, Math.round((b.fresh / peak) * 100));
      return `<span class="news-bar${scope.has(b.date) ? " is-on" : ""}"
        style="--h:${h}%" title="${monthDay(b.date)}: ${num.format(b.fresh)} new,
        ${num.format(b.backfill)} backfilled"><i></i></span>`;
    }).join("");
    return `<div class="news-cadence">
      <p class="p-h3-sub">New sales per refresh · ${monthDay(recent[0].date)} to
        ${monthDay(recent[recent.length - 1].date)}</p>
      <div class="news-bars">${bars}</div></div>`;
  }

  function newsTableHtml(groups, sales, hidden = 0, total = 0) {
    if (!groups.length) {
      // A filtered-out feed and a quiet refresh look identical on screen and
      // have opposite meanings, so the empty state says which one this is.
      if (hidden && hidden === total) {
        return `<p class="p-empty">All ${num.format(total)}
          new ${total === 1 ? "sale" : "sales"} in this window are hidden by your
          filters. Widen the period or clear a filter to see them.</p>`;
      }
      return `<p class="p-empty">No new ${state.newsSource === "HDB" ? "HDB "
        : state.newsSource === "URA" ? "private " : ""}sales in this window.
        ${state.newsRange === "latest"
          ? "Try a wider range — a quiet refresh is normal."
          : ""}</p>`;
    }
    const rows = groups.map((g) => {
      const open = state.newsExpanded.has(g.id);
      const head = `
        <tr class="news-row${open ? " is-open" : ""}" data-newsid="${escapeHtml(g.id)}"
            tabindex="0" role="button" aria-expanded="${open}">
          <td class="news-name">
            <span class="news-top">
              <i class="mk mk--${g.source === "HDB" ? "hdb" : "ura"}" aria-hidden="true"></i>
              <span class="news-nm">${escapeHtml(g.name)}</span>
            </span>
            <span class="news-sub">${escapeHtml(g.model || "")} · ${escapeHtml(g.area)}</span>
          </td>
          <td class="num">${num.format(g.txns.length)}</td>
          <td class="num">${psfText(g.psf, "sale")}</td>
          <td class="num news-vs${vsClass(g.vs)}">${vsText(g.vs)}</td>
          <td class="news-when">${g.newest === g.oldest ? shortMonth(g.newest)
            : `${shortMonth(g.oldest)}–${shortMonth(g.newest)}`}</td>
          <td class="news-go">${g.onMap
            ? `<button type="button" class="news-link" data-newsgo="${escapeHtml(g.id)}"
                 title="Show ${escapeHtml(g.name)} on the map">Map</button>`
            : ""}</td>
        </tr>`;
      if (!open) return head;
      const detail = g.txns.slice(0, 40).map((t) => `
        <tr><td>${monthLabel(t.date)}</td>
          <td class="num">${money(t.price)}</td>
          <td class="num">${t.sqft ? num.format(Math.round(t.sqft)) : "—"}</td>
          <td class="num">${psfText(t.psf, "sale")}</td>
          <td class="num${vsClass(t.vs_median)}">${vsText(t.vs_median)}</td>
          <td>${escapeHtml(t.storey || "—")}</td></tr>`).join("");
      return head + `
        <tr class="news-detail"><td colspan="6">
          <div class="p-table-wrap"><table class="p-table">
            <thead><tr><th>Month</th><th class="num">Price</th><th class="num">Sqft</th>
              <th class="num">PSF</th><th class="num">vs median</th><th>Storey</th></tr></thead>
            <tbody>${detail}</tbody></table></div>
          ${g.txns.length > 40 ? `<p class="p-foot">Showing 40 of
            ${num.format(g.txns.length)}.</p>` : ""}
        </td></tr>`;
    }).join("");

    return `<div class="news-table-wrap">
      <table class="news-table">
        <caption class="news-caption">${num.format(sales)}
          new ${sales === 1 ? "sale" : "sales"} across
          ${num.format(groups.length)} ${groups.length === 1 ? "property" : "properties"}.
          Click a row for the individual sales.</caption>
        <thead><tr><th>Property</th><th class="num">New</th>
          <th class="num">Median psf</th><th class="num">vs 6-mo</th>
          <th class="news-when">Sold</th>
          <th><span class="sr-only">Map</span></th></tr></thead>
        <tbody>${rows}</tbody></table></div>`;
  }

  /** The badge is the count of genuinely new sales in the newest refresh —
   *  not the batch total, which a backfill would inflate into the thousands. */
  function syncNewsBadge() {
    const latest = state.news?.batches?.[0];
    const n = latest ? latest.fresh : 0;
    el.newsCount.textContent = num.format(n);
    el.newsCount.hidden = !n;
    el.newsToggle.title = latest
      ? `${num.format(n)} new sale${n === 1 ? "" : "s"} in the refresh of ${monthDay(latest.date)}`
      : "Transactions that appeared in the data since earlier refreshes";
  }

  function setNewsRange(range) {
    state.newsRange = range;
    for (const chip of el.newsRangeChips.querySelectorAll(".chip")) {
      const on = chip.dataset.newsrange === range;
      chip.classList.toggle("is-on", on);
      chip.setAttribute("aria-pressed", String(on));
    }
    renderNews();
  }

  function setNewsSource(source) {
    state.newsSource = source;
    for (const chip of el.newsSourceChips.querySelectorAll(".chip")) {
      const on = chip.dataset.newssource === source;
      chip.classList.toggle("is-on", on);
      chip.setAttribute("aria-pressed", String(on));
    }
    renderNews();
  }

  // ── schools & P1 distance rings ───────────────────────────────────────

  let schoolLayer, ringLayer;

  function toggleSchools() {
    state.showSchools = !state.showSchools;
    el.schoolsToggle.classList.toggle("is-on", state.showSchools);
    el.schoolsToggle.setAttribute("aria-pressed", String(state.showSchools));
    if (el.legendSchool) el.legendSchool.hidden = !state.showSchools;
    if (!state.showSchools) clearSchoolSelection();
    renderSchools();
  }

  function renderSchools() {
    schoolLayer.clearLayers();
    if (!state.showSchools) return;

    for (const school of state.schools) {
      if (school.lat == null || school.lng == null) continue;
      const selected = isPicked(school);
      const marker = L.marker([school.lat, school.lng], {
        icon: L.divIcon({
          className: "sk-wrap" + (selected ? " is-selected" : ""),
          html: `<span class="sk" title="${escapeHtml(school.name)}"></span>`,
          iconSize: [18, 18],
          iconAnchor: [9, 9],
        }),
        title: `${school.name} — click to ${selected ? "remove from" : "add to"} the catchment comparison`,
        // Below property markers: the properties are the subject, schools the
        // reference layer.
        zIndexOffset: -500,
      });
      marker.on("click", (e) => {
        L.DomEvent.stop(e);
        selectSchool(school);
      });
      marker.addTo(schoolLayer);
    }
  }

  const isPicked = (school) =>
    state.schoolPicks.some((s) => s.postal === school.postal);

  /** Clicking a school toggles it in or out of the comparison set.
   *
   *  Toggling rather than replacing is what makes the intersection question
   *  askable at all, and it keeps the escape hatch: clicking the only picked
   *  school again clears everything. */
  function selectSchool(school) {
    state.schoolPicks = isPicked(school)
      ? state.schoolPicks.filter((s) => s.postal !== school.postal)
      : [...state.schoolPicks, school];

    if (!state.schoolPicks.length) {
      clearSchoolSelection();
      renderSchools();
      return;
    }
    state.selectedId = null;          // the panel shows one thing at a time
    drawRings(state.schoolPicks);
    renderSchools();
    renderSchoolPanel();
    renderMarkers();
  }

  function clearSchoolSelection() {
    state.schoolPicks = [];
    ringLayer.clearLayers();
    if (!state.selectedId) closePanel();
  }

  function drawRings(schools) {
    ringLayer.clearLayers();
    const points = [];
    for (const school of schools) {
      const centre = [school.lat, school.lng];
      points.push(centre);
      // Outer first so the 1 km ring paints over it.
      for (const radius of [...P1_BANDS].reverse()) {
        L.circle(centre, {
          radius,
          className: radius === 1000 ? "ring ring--1km" : "ring ring--2km",
          interactive: false,
        }).addTo(ringLayer);
      }
    }
    if (!points.length) return;

    // latLng.toBounds() takes the box's full width in metres and needs no map.
    // Circle.getBounds() would be the obvious call, but it reads this._map and
    // throws on a circle that hasn't been added yet.
    const outer = P1_BANDS[P1_BANDS.length - 1];
    let bounds = L.latLng(points[0]).toBounds(outer * 2.4);
    for (const pt of points.slice(1)) {
      bounds = bounds.extend(L.latLng(pt).toBounds(outer * 2.4));
    }
    map.fitBounds(bounds, { maxZoom: 16 });
  }

  const OUTER_BAND = P1_BANDS[P1_BANDS.length - 1];

  /** Watched properties measured against every picked school.
   *
   *  `scope` decides what qualifies: "all" keeps only properties inside the
   *  outer band of *every* school — the intersection, which is the point of
   *  picking more than one — while "any" keeps a property near at least one.
   *
   *  Ranked by the **farthest** school, not the nearest. A property 200 m from
   *  one school and 1.9 km from the other is a worse joint catchment than one
   *  sitting 1.1 km from both, and ranking on the nearest would put it first.
   *
   *  Runs over the visible set, so every other filter still applies. */
  function propertiesNearSchools(schools, scope = state.schoolScope) {
    const out = [];
    for (const prop of visibleProperties()) {
      if (prop.lat == null || prop.lng == null) continue;
      const txns = matchingTxns(prop);
      if (!txns.length) continue;

      const dists = schools.map((s) => distanceM(s.lat, s.lng, prop.lat, prop.lng));
      const worst = Math.max(...dists);
      const best = Math.min(...dists);
      const qualifies = scope === "all" ? worst <= OUTER_BAND : best <= OUTER_BAND;
      if (!qualifies) continue;

      out.push({
        prop, dists, worst, best, txns,
        within1: dists.filter((d) => d <= P1_BANDS[0]).length,
      });
    }
    return out.sort((a, b) => (scope === "all" ? a.worst - b.worst : a.best - b.best));
  }

  /** Schools worth adding next: ranked by how far they are from the *farthest*
   *  already-picked school, because a candidate only widens a usable
   *  intersection if it is close to all of them, not just to one. */
  function schoolsNearPicks(schools, limit = 8) {
    const out = [];
    for (const cand of state.schools) {
      if (isPicked(cand) || cand.lat == null || cand.lng == null) continue;
      const dists = schools.map((s) => distanceM(s.lat, s.lng, cand.lat, cand.lng));
      const worst = Math.max(...dists);
      // Beyond two outer bands apart there is no overlap left to find.
      if (worst > OUTER_BAND * 2) continue;
      out.push({ school: cand, worst, dists });
    }
    return out.sort((a, b) => a.worst - b.worst).slice(0, limit);
  }

  function renderSchoolPanel() {
    const picks = state.schoolPicks;
    if (!picks.length) return;

    const multi = picks.length > 1;
    const scope = state.schoolScope;
    const near = propertiesNearSchools(picks);
    const nearby = schoolsNearPicks(picks);
    const shown = visibleProperties().length;

    // The index badge must not run into the number: "1" next to "368 m" reads
    // as 1368 m. It gets its own boxed element and a gap, and each school sits
    // on its own line, so the digit can only be read as a label.
    const distCell = (n) => picks.map((s, i) => {
      const d = n.dists[i];
      const cls = d <= P1_BANDS[0] ? "sp-d sp-d--1km" : "sp-d";
      return `<span class="${cls}" title="${escapeHtml(s.name)}">${
        multi ? `<i class="sp-d-n" aria-hidden="true">${i + 1}</i>` : ""
      }<span class="sp-d-v">${fmtDist(d)}</span></span>`;
    }).join("");

    const rows = near.map((n) => `<tr>
        <td>${escapeHtml(n.prop.name)}
          <span class="sp-model">${escapeHtml(
            [n.prop.address && n.prop.address !== n.prop.name ? n.prop.address : "",
             n.prop.model].filter(Boolean).join(" · "))}</span></td>
        <td class="sp-dists">${distCell(n)}</td>
        <td class="num">${psfText(medianPsf(n.txns))}</td>
        <td class="num">${n.prop.top_year || "—"}</td>
      </tr>`).join("");

    el.panelBody.innerHTML = `
      <p class="p-eyebrow"><i class="sk sk--legend" aria-hidden="true"></i>${
        multi ? `${picks.length} primary schools` : "Primary school"}</p>
      <h2 class="p-name">${multi ? "School catchment overlap"
                                 : escapeHtml(picks[0].name)}</h2>
      <p class="p-sub">${multi
        ? "Properties measured against every school below"
        : `${escapeHtml(picks[0].address)} · S(${escapeHtml(picks[0].postal)})`}</p>

      <ol class="sp-picks">${picks.map((s, i) => `<li>
        <span class="sp-pick-n">${i + 1}</span>
        <span class="sp-pick-name">${escapeHtml(s.name)}</span>
        <button type="button" class="sp-pick-x" data-unpick="${escapeHtml(s.postal)}"
                aria-label="Remove ${escapeHtml(s.name)}">&times;</button>
      </li>`).join("")}</ol>

      <div class="p-hero">
        <span class="p-hero-value">${near.length}</span>
        <span class="p-hero-unit">within 2 km${
          multi ? (scope === "all" ? " of all" : " of any") : ""}</span>
      </div>
      <p class="p-hero-label">
        Of the ${num.format(shown)} watched propert${shown === 1 ? "y" : "ies"}
        currently shown${near.filter((n) => n.within1 === picks.length).length
          ? ` · ${near.filter((n) => n.within1 === picks.length).length} inside 1 km${
              multi ? " of every school" : ""}`
          : ""}
      </p>

      ${multi ? `<div class="chips sp-scope" role="group" aria-label="Catchment scope">
        <button type="button" class="chip${scope === "all" ? " is-on" : ""}"
                data-scope="all" aria-pressed="${scope === "all"}">Near all</button>
        <button type="button" class="chip${scope === "any" ? " is-on" : ""}"
                data-scope="any" aria-pressed="${scope === "any"}">Near any</button>
      </div>` : ""}

      ${picks.map((s, i) => p1Html(s, i, multi)).join("")}

      <h3 class="p-h3">Properties${multi ? " in the overlap" : " within 2 km"}</h3>
      <p class="p-h3-sub">${multi
        ? `Sorted by the ${scope === "all" ? "farthest" : "nearest"} of the ${picks.length} schools`
        : "Sorted by distance"} · bold = inside 1 km</p>
      ${near.length ? `<div class="p-table-wrap"><table class="p-table sp-table">
        <thead><tr><th>Project / address</th><th>Distance</th>
          <th class="num">Median psf</th><th class="num">TOP</th></tr></thead>
        <tbody>${rows}</tbody></table></div>`
        : `<p class="p-empty">No watched property is within 2 km of ${
            multi && scope === "all" ? "all of these schools" : "this selection"}.${
            multi && scope === "all" ? " Try “Near any”, or drop a school." : ""}</p>`}

      <h3 class="p-h3" style="margin-top:22px">Add another school</h3>
      <p class="p-h3-sub">Nearest to ${multi ? "all picks" : "this school"}${
        multi ? ", by the farthest of them" : ""} — click to add</p>
      ${nearby.length ? `<ul class="sp-nearby">${nearby.map((n) => `<li>
          <button type="button" data-pick="${escapeHtml(n.school.postal)}">
            <span class="sp-nb-name">${escapeHtml(n.school.name)}</span>
            <span class="sp-nb-d">${fmtDist(n.worst)}</span>
          </button></li>`).join("")}</ul>`
        : `<p class="p-empty">No other school is close enough to overlap.</p>`}

      <p class="sp-note">Straight-line distance from each school's registered
        postal code to each block's geocoded position — MOE measures the same
        way, but treat anything near the 1 km boundary as indicative and check
        MOE's own tool before relying on it. Being inside 1 km is a
        registration priority, not a guarantee of a place.</p>
    `;

    for (const btn of el.panelBody.querySelectorAll("[data-unpick]")) {
      btn.addEventListener("click", () => {
        const s = picks.find((p) => p.postal === btn.dataset.unpick);
        if (s) selectSchool(s);           // toggling off, same code path
      });
    }
    for (const btn of el.panelBody.querySelectorAll("[data-pick]")) {
      btn.addEventListener("click", () => {
        const s = state.schools.find((p) => p.postal === btn.dataset.pick);
        if (s) selectSchool(s);
      });
    }
    for (const btn of el.panelBody.querySelectorAll("[data-scope]")) {
      btn.addEventListener("click", () => {
        state.schoolScope = btn.dataset.scope;
        renderSchoolPanel();
      });
    }

    el.panel.hidden = false;
    el.scrim.hidden = false;
    if (state.chart) { state.chart.destroy(); state.chart = null; }
  }

  const fmtDist = (m) =>
    m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(2)} km`;

  // ── P1 registration outcomes ──────────────────────────────────────────

  const P1_BANDS_KEYS = ["within_1km", "1_2km", "outside_2km"];
  const P1_BAND_LABEL = { within_1km: "≤1 km", "1_2km": "1–2 km", outside_2km: ">2 km" };
  const P1_OUTCOME = {
    in:     { text: "No ballot", cls: "is-in",     title: "All applicants in this band were placed" },
    ballot: { text: "Balloted",  cls: "is-ballot", title: "Balloting decided places in this band" },
    none:   { text: "Filled up", cls: "is-none",   title: "The school filled before reaching this band" },
  };
  // Phases with a distance rule. 0 and 1 are sibling and alumni phases, where
  // distance plays no part, so showing bands against them would be noise.
  const P1_PHASES = ["2A", "2B", "2C", "2CS"];
  const P1_PHASE_LABEL = { "2A": "2A", "2B": "2B", "2C": "2C", "2CS": "2C Supp" };

  /** Past P1 outcomes for one school, newest year first.
   *
   *  The band row is the point. MOE states a single cut-off — the band the
   *  school filled at — and everything nearer got in outright while everything
   *  further away got nothing. Presented as three separate yes/no flags it
   *  would read as the opposite of what it means, so each band is labelled
   *  with what actually happened to it and MOE's own sentence is printed
   *  underneath for anyone who wants to check the reading. */
  function p1Html(school, index, multi) {
    const rows = (school.p1 || []).filter((r) => P1_PHASES.includes(r.phase));
    const heading = multi
      ? `<span class="sp-pick-n">${index + 1}</span> ${escapeHtml(school.name)}`
      : "P1 registration outcomes";

    if (!rows.length) {
      return `<h3 class="p-h3" style="margin-top:22px">${heading}</h3>
        <p class="p-empty">MOE published no P1 registration data for this school
          — schools that are merging or not taking a P1 intake are left out.</p>`;
    }

    const years = [...new Set(rows.map((r) => r.year))].sort().reverse();
    const blocks = years.map((year) => {
      const forYear = P1_PHASES
        .map((ph) => rows.find((r) => r.year === year && r.phase === ph))
        .filter(Boolean);

      const body = forYear.map((r) => {
        // A phase with no vacancies was never run for this school; saying so
        // beats an em-dash the reader has to interpret.
        const notRun = !r.vacancies;
        const ratio = notRun ? "" 
          : `${num.format(r.applicants ?? 0)} for ${num.format(r.vacancies)}`;

        // MOE's own sentence rides along as the row tooltip. The verdicts are
        // derived, so the wording they came from stays reachable even though
        // it is no longer printed under the table.
        const src = r.note ? ` title="${escapeHtml(r.note)}"` : "";

        const cells = notRun
          ? `<td class="p1-flat" colspan="3">Not conducted</td>`
          : r.bands
            ? P1_BANDS_KEYS.map((b) => {
                const o = P1_OUTCOME[r.bands[b]];
                return o ? `<td class="p1-cell ${o.cls}" title="${o.title}">${o.text}</td>`
                         : `<td class="p1-cell">—</td>`;
              }).join("")
            : `<td class="p1-flat" colspan="3">Not stated by MOE</td>`;

        return `<tr${src}>
          <td class="p1-phase">${P1_PHASE_LABEL[r.phase]}</td>
          <td class="num p1-ratio">${ratio}</td>
          ${cells}
        </tr>`;
      }).join("");

      return `<p class="p1-year">${year} exercise</p>
        <div class="p-table-wrap"><table class="p-table p1-table">
          <thead><tr>
            <th>Phase</th><th class="num">Applied</th>
            ${P1_BANDS_KEYS.map((b) =>
              `<th class="p1-cell">${P1_BAND_LABEL[b]}</th>`).join("")}
          </tr></thead>
          <tbody>${body}</tbody></table></div>`;
    }).join("");

    return `<h3 class="p-h3" style="margin-top:22px">${heading}</h3>
      <p class="p-h3-sub">${years.length === 1
        ? `${years[0]} only — MOE replaces this page each year, so later years accumulate here`
        : `${years[years.length - 1]}–${years[0]}`}</p>
      ${blocks}`;
  }

  // ── panel ─────────────────────────────────────────────────────────────

  function selectProperty(id) {
    state.schoolPicks = [];           // the panel shows one thing at a time
    ringLayer.clearLayers();
    renderSchools();
    state.selectedId = id;
    renderPanel();
    renderMarkers();
    const marker = state.markers.get(id);
    if (marker) map.panTo(marker.getLatLng(), { animate: true });
  }

  function closePanel() {
    state.selectedId = null;
    el.panel.hidden = true;
    el.scrim.hidden = true;
    if (state.chart) { state.chart.destroy(); state.chart = null; }
    if (state.schoolPicks.length) {
      state.schoolPicks = [];
      ringLayer.clearLayers();
      renderSchools();
    }
    renderMarkers();
  }

  function renderPanel() {
    const prop = state.properties.find((p) => p.id === state.selectedId);
    if (!prop) return;

    const txns = matchingTxns(prop);
    const psf = medianPsf(txns);
    const shape = prop.source === "HDB" ? "mk--hdb" : "mk--ura";
    const kind = prop.source === "HDB" ? "HDB Resale" : "Private";

    // For HDB the address *is* the name, so it would just repeat the heading.
    const growthView = state.measure === "growth";
    const subtitle = [prop.type, prop.address, prop.segment]
      .filter(Boolean)
      .filter((v) => v !== prop.name)
      .filter((v, i, a) => a.indexOf(v) === i)
      .join(" · ");

    el.panelBody.innerHTML = `
      <p class="p-eyebrow"><i class="mk ${shape}" style="background:${psfColour(psf)}"></i>${kind}</p>
      <h2 class="p-name">${escapeHtml(prop.name)}</h2>
      <p class="p-sub">${escapeHtml(subtitle)}</p>

      <div class="p-hero">
        <span class="p-hero-value">${psfText(psf)}</span>
        <span class="p-hero-unit">${basis().heroUnit}</span>
      </div>
      <p class="p-hero-label">Median across the selected period</p>

      <div class="p-stats">${seriesStats(prop, txns).map(([k, v]) =>
        `<div class="p-stat"><div class="p-stat-k">${k}</div>
          <div class="p-stat-v">${v}</div></div>`).join("")}
      </div>

      ${growthHtml(growth(txns))}
      ${phaseHtml(phase(saleTxns(prop)))}
      ${yieldHtml(rentalYield(prop), prop)}
      ${factsHtml(prop)}

      <div class="cmp-chart-head">
        <div class="cmp-chart-titles">
          <h3 class="p-h3" id="panelChartTitle">${growthView
            ? basis().growthTitle : basis().chartTitle}</h3>
          <p class="p-h3-sub" id="panelChartSub">${txns.length
            ? (growthView ? "Change since the first month in the selected period"
                          : cadence(prop))
            : `${cadence(prop)} — no data in range`}</p>
        </div>
        <div class="chips" id="panelModeChips" role="group" aria-label="Chart measure">
          <button type="button" class="chip${growthView ? "" : " is-on"}"
                  data-cmpmode="psf" aria-pressed="${!growthView}">${
                    isRent() ? "Rent psf" : "Price psf"}</button>
          <button type="button" class="chip${growthView ? " is-on" : ""}"
                  data-cmpmode="growth" aria-pressed="${growthView}">% growth</button>
        </div>
      </div>
      <div class="chart-box"><canvas id="psfChart"></canvas></div>

      <h3 class="p-h3">${isRent() ? "Recent rents" : "Recent transactions"}</h3>
      <p class="p-h3-sub">Newest first${txns.length > 12 ? ", latest 12 of " + txns.length : ""}</p>
      ${transactionsTable(prop, txns)}
    `;

    el.panel.hidden = false;
    el.scrim.hidden = false;
    for (const chip of el.panelBody.querySelectorAll("#panelModeChips .chip")) {
      chip.addEventListener("click", () => setMeasure(chip.dataset.cmpmode));
    }
    drawChart(txns);
  }

  /** The growth headline. Under a year, an annualised rate would be an
   *  extrapolation from too little data, so the plain change is shown and
   *  labelled as such. */
  function growthHtml(g) {
    if (!g) {
      return `<div class="p-growth p-growth--empty">
        Not enough ${basis().noun} in this period to measure growth.</div>`;
    }
    const annual = g.annual != null;
    const value = annual ? g.annual : g.total;
    const dir = value > 0 ? "up" : value < 0 ? "down" : "flat";
    return `<div class="p-growth is-${dir}">
      <div class="p-growth-main">
        <span class="p-growth-value">${pct(value)}</span>
        <span class="p-growth-unit">${annual ? "per year" : "over the period"}</span>
      </div>
      <p class="p-growth-note">
        ${annual ? "Compound annual growth in median psf" : "Change in median psf"} ·
        ${psfText(g.from)} → ${psfText(g.to)} ·
        ${monthLabel(g.firstDate)} – ${monthLabel(g.lastDate)}
        ${annual ? `(${g.years.toFixed(1)} yrs)` : ""}
      </p>
    </div>`;
  }

  /** The phase verdict. The rate is shown in every case, including "Peaked" —
   *  a reader who disagrees with the classification can see the number it was
   *  drawn from, and the wording never implies the trend will continue. */
  function phaseHtml(p) {
    if (!p) {
      return `<div class="p-phase p-phase--empty">
        <span class="p-phase-tag">Price phase</span>
        Needs at least ${PHASE_MIN_MONTHS} months of sales spanning
        ${PHASE_MIN_SPAN_YEARS} years to classify. Widen the period.
      </div>`;
    }
    const note = p.significant
      ? `Trend of ${pct(p.annual)} a year is clear of the noise in this history`
      : `Fitted trend is ${pct(p.annual)} a year, but the scatter is wide enough
         that flat is just as consistent with the data`;

    return `<div class="p-phase is-${p.key}">
      <div class="p-phase-head">
        <span class="p-phase-tag">Price phase</span>
        <span class="p-phase-label">${p.label}</span>
      </div>
      <p class="p-phase-note">${note} ·
        ${p.months} months over ${p.years.toFixed(1)} yrs ·
        fit R²&nbsp;${p.r2.toFixed(2)}</p>
      <p class="p-phase-caveat">Describes prices already transacted, not a forecast.</p>
    </div>`;
  }

  function yieldHtml(y, prop) {
    if (!y) {
      const why = (prop.rents || []).length
        ? "No rental contracts overlap this period."
        : prop.source === "HDB"
          ? "No approved rentals published for this block and flat type."
          : "URA publishes a median only where a project had enough rental contracts.";
      return `<div class="p-yield p-yield--empty">
        <span class="p-yield-tag">Gross rental yield</span> ${why}</div>`;
    }
    // URA publishes a median per quarter and not the number of leases behind
    // it, so only HDB can honestly quote a contract count. Reporting the
    // quarter count as "contracts" would overstate what is known.
    const depth = prop.source === "HDB"
      ? (y.contracts ? ` · ${num.format(y.contracts)} contracts` : "")
      : ` · ${y.months} quarterly medians`;
    const src = prop.source === "HDB"
      ? `HDB approved rentals, converted to psf using this block's median floor area`
      : `URA median rent for the project`;
    return `<div class="p-yield">
      <div class="p-yield-head">
        <span class="p-yield-tag">Gross rental yield</span>
        <span class="p-yield-value">${(y.value * 100).toFixed(2)}%</span>
      </div>
      <p class="p-yield-note">
        ${y.rentPsf.toFixed(2)} psf/month × 12 ÷ ${psfText(y.psf, "sale")} ·
        ${src} · ${monthLabel(y.firstDate)} – ${monthLabel(y.lastDate)}${depth}
      </p>
      <p class="p-yield-caveat">Before maintenance, tax, agent fees and vacancy.${
        y.matched ? "" : " Rent taken from the latest published quarters — " +
          "the selected price period predates published rental data."}</p>
    </div>`;
  }

  function factsHtml(prop) {
    const l = lease(prop);
    const rows = [];

    if (l.label) rows.push(["Tenure", l.label]);
    if (prop.top_year) {
      rows.push([prop.source === "HDB" ? "Completed" : "TOP", String(prop.top_year)]);
    }
    if (prop.lease_start) rows.push(["Lease start", String(prop.lease_start)]);
    if (l.yearsLeft != null) {
      rows.push([
        "Lease remaining",
        `${Math.floor(l.yearsLeft)} years <span class="p-fact-sub">· expires ${l.expiry}</span>`,
      ]);
    }
    if (prop.flat_model) rows.push(["Flat model", prop.flat_model]);
    if (prop.district_town && prop.source === "URA") {
      rows.push(["District", `D${String(prop.district_town).padStart(2, "0")}`]);
    }
    if (!rows.length) return "";

    return `<h3 class="p-h3">Property</h3>
      <p class="p-h3-sub">Lease remaining is as of today</p>
      <dl class="p-facts">${rows.map(
        ([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl>`;
  }

  function compactMoney(v) {
    if (v == null) return "—";
    return v >= 1e6 ? "$" + (v / 1e6).toFixed(2) + "M" : "$" + Math.round(v / 1e3) + "k";
  }

  function transactionsTable(prop, txns) {
    if (!txns.length) {
      return `<p class="p-empty">${isRent()
        ? "No published rent in the selected period."
        : "No transactions in the selected period."}</p>`;
    }
    if (isRent()) return rentTable(prop, txns);
    const rows = [...txns].reverse().slice(0, 12).map((t) => `
      <tr>
        <td>${monthLabel(t.date)}</td>
        <td class="num">${money(t.price)}</td>
        <td class="num">${t.area_sqft ? num.format(Math.round(t.area_sqft)) : "—"}</td>
        <td class="num">${psfText(t.psf)}</td>
        <td>${escapeHtml(t.storey || "—")}</td>
      </tr>`).join("");
    return `<div class="p-table-wrap"><table class="p-table">
      <thead><tr><th>Month</th><th class="num">Price</th><th class="num">Sqft</th>
      <th class="num">PSF</th><th>Storey</th></tr></thead>
      <tbody>${rows}</tbody></table></div>`;
  }

  /** A rent point carries a date, a psf and — for HDB only — the number of
   *  contracts behind it. No price, no floor area, no storey, so those columns
   *  are dropped rather than filled with dashes. URA gets no count column at
   *  all: it publishes a quarterly median and not the leases behind it, and an
   *  empty "Contracts" column invites the reader to assume one (§12.1). */
  function rentTable(prop, points) {
    const hdb = prop.source === "HDB";
    const rows = [...points].reverse().slice(0, 12).map((r) => `
      <tr>
        <td>${monthLabel(r.date)}</td>
        <td class="num">${psfText(r.psf)}</td>
        ${hdb ? `<td class="num">${r.n ? num.format(r.n) : "—"}</td>` : ""}
      </tr>`).join("");

    return `<div class="p-table-wrap"><table class="p-table">
      <thead><tr><th>${hdb ? "Month" : "Quarter"}</th>
      <th class="num">Rent psf</th>
      ${hdb ? `<th class="num">Contracts</th>` : ""}</tr></thead>
      <tbody>${rows}</tbody></table></div>
      <p class="p-table-note">${hdb
        ? "HDB approved rentals, converted to psf using this block's median floor area."
        : "URA publishes a median per quarter, not the number of leases behind it."}</p>`;
  }

  // ── chart ─────────────────────────────────────────────────────────────

  function drawChart(txns) {
    const canvas = $("psfChart");
    if (!canvas) return;
    if (state.chart) { state.chart.destroy(); state.chart = null; }
    if (!txns.length) return;

    const series = monthlyMedians(txns);
    if (!series.length) return;
    const growthMode = state.measure === "growth";
    const labels = series.map((s) => s[0]);
    // Rebased to the first month in the selected period, so the line answers
    // "how much has this moved since then" rather than "what does it cost".
    const base = series[0][1];
    const values = series.map((s) => (growthMode
      ? +(((s[1] / base) - 1) * 100).toFixed(1)
      : Math.round(s[1])));

    const accent = cssVar("--accent");
    const ink = cssVar("--text-secondary");
    const muted = cssVar("--text-muted");
    const grid = cssVar("--gridline");
    const surface = cssVar("--surface-1");

    state.chart = new Chart(canvas.getContext("2d"), {
      type: "line",
      data: {
        labels,
        datasets: [{
          label: "Median psf",
          data: values,
          borderColor: accent,
          borderWidth: 2,
          backgroundColor: cssVar("--accent-soft"),
          fill: true,
          tension: 0.25,
          pointRadius: labels.length > 40 ? 0 : 3,
          pointHoverRadius: 7,
          pointBackgroundColor: surface,
          pointBorderColor: accent,
          pointBorderWidth: 2,
          pointHitRadius: 14,          // generous hit target, not the 3px dot
        }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: "index", intersect: false },
        plugins: {
          legend: { display: false },   // single series — the heading names it
          tooltip: {
            backgroundColor: surface,
            titleColor: cssVar("--text-primary"),
            bodyColor: ink,
            borderColor: grid,
            borderWidth: 1,
            padding: 9,
            displayColors: false,
            callbacks: {
              title: (items) => monthLabel(items[0].label),
              label: (item) => {
                if (!growthMode) return psfText(item.parsed.y) + " " + basis().unit;
                const raw = series[item.dataIndex][1];
                const g = growthAt(base, raw, labels[0], labels[item.dataIndex]);
                return [
                  `${pct(g.cum)} since ${monthLabel(labels[0])}`,
                  g.annual != null
                    ? `${pct(g.annual)} a year (CAGR)`
                    : `under a year — no annual rate yet`,
                  `${psfText(raw)} ${basis().unit}`,
                ];
              },
            },
          },
        },
        scales: {
          x: {
            grid: { display: false },
            border: { color: grid },
            ticks: {
              color: muted, font: { size: 10 }, maxRotation: 0, autoSkipPadding: 18,
              callback(value, index) { return shortMonth(this.getLabelForValue(index)); },
            },
          },
          y: {
            grid: {
              drawTicks: false,
              color: (ctx) => (growthMode && ctx.tick.value === 0
                ? cssVar("--baseline") : grid),
            },
            border: { display: false },
            ticks: {
              color: muted, font: { size: 10 }, padding: 6, maxTicksLimit: 5,
              callback: (v) => (growthMode
                ? (v > 0 ? "+" : "") + v + "%"
                : psfText(v)),
            },
          },
        },
      },
    });
  }

  function escapeHtml(s) {
    return String(s ?? "").replace(/[&<>"']/g,
      (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  // ── controls ──────────────────────────────────────────────────────────

  function syncRangeUI() {
    const last = state.months.length - 1 || 1;
    el.rangeStart.value = state.startIdx;
    el.rangeEnd.value = state.endIdx;
    el.drFill.style.left = (state.startIdx / last) * 100 + "%";
    el.drFill.style.width = ((state.endIdx - state.startIdx) / last) * 100 + "%";
    const [from, to] = rangeBounds();
    el.rangeLabel.textContent = `${monthLabel(from)} – ${monthLabel(to)}`;
  }

  /** The month a preset starts at, or null when the history is too short —
   *  a 10Y button on 9 years of data would just be "All" under another name. */
  function presetStart(preset) {
    const months = state.months;
    if (!months.length) return null;
    if (preset.id === "all") return 0;

    const last = months[months.length - 1];
    const target = preset.id === "ytd"
      ? `${last.slice(0, 4)}-01-01`
      : `${+last.slice(0, 4) - preset.years}${last.slice(4)}`;

    if (target <= months[0]) return null;           // not enough history
    const idx = months.findIndex((m) => m >= target);
    return idx === -1 ? null : idx;
  }

  /** Where the period starts on load and after Reset. `presetStart` returns
   *  null when the history is shorter than the preset, so a young dataset
   *  opens on everything it has rather than on nothing. */
  function defaultStartIdx() {
    const preset = PERIOD_PRESETS.find((p) => p.id === DEFAULT_PERIOD);
    const start = preset ? presetStart(preset) : null;
    return start == null ? 0 : start;
  }

  function buildPresets() {
    el.presets.innerHTML = PERIOD_PRESETS.map((p) => {
      const start = presetStart(p);
      const off = start === null;
      return `<button type="button" class="preset${off ? " is-off" : ""}"
        data-preset="${p.id}" ${off ? "disabled" : ""} aria-pressed="false"
        ${off ? `title="Not enough history for ${p.label}"` : ""}>${p.label}</button>`;
    }).join("");

    for (const btn of el.presets.querySelectorAll(".preset")) {
      btn.addEventListener("click", () => applyPreset(btn.dataset.preset));
    }
  }

  function applyPreset(id) {
    const preset = PERIOD_PRESETS.find((p) => p.id === id);
    const start = preset && presetStart(preset);
    if (start === null || start === undefined) return;
    state.startIdx = start;
    state.endIdx = state.months.length - 1;
    applyRange();
  }

  /** Light whichever preset the current range happens to equal, including
   *  after dragging a thumb onto one — the slider and the buttons are two
   *  views of one range, not two separate controls. */
  function syncPresets() {
    const last = state.months.length - 1;
    for (const btn of el.presets.querySelectorAll(".preset")) {
      const preset = PERIOD_PRESETS.find((p) => p.id === btn.dataset.preset);
      const start = preset ? presetStart(preset) : null;
      const on = start !== null && state.startIdx === start && state.endIdx === last;
      btn.classList.toggle("is-on", on);
      btn.setAttribute("aria-pressed", String(on));
    }
  }

  function applyRange() {
    syncRangeUI();
    syncPresets();
    applyFilters();
  }

  function onRangeInput() {
    let a = +el.rangeStart.value, b = +el.rangeEnd.value;
    if (a > b) [a, b] = [b, a];          // let either thumb pass the other
    state.startIdx = a;
    state.endIdx = b;
    applyRange();
  }

  /** An empty box means "no limit". Zero is a real bound, so `|| null` would
   *  be wrong here — only a blank or unparseable value clears the filter. */
  function numOrNull(input) {
    const raw = input.value.trim();
    if (raw === "") return null;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? n : null;
  }

  function readValueFilters() {
    for (const [key, input] of VALUE_FILTERS) state[key] = numOrNull(input);
    applyFilters();
  }

  function onLeaseInput() {
    state.minLease = +el.minLease.value;
    syncLeaseUI();
    applyFilters();
  }

  const LEASE_BUCKET = 5;   // years per bar

  /** Histogram of lease remaining, drawn on the slider's own 0..max scale so
   *  each bar sits above the position that selects it.
   *
   *  Counts ignore the lease filter (see passesProperty) — the distribution
   *  has to stay still while you drag, or the shape you are aiming at moves
   *  as you approach it. Dragging only changes which bars read as kept. */
  function renderLeaseHistogram() {
    if (!el.leaseHist) return;
    const max = state.leaseMax || 99;
    const bars = Math.max(1, Math.ceil(max / LEASE_BUCKET));
    const counts = new Array(bars).fill(0);
    let noLease = 0;

    for (const p of state.properties) {
      if (!passesProperty(p, "lease")) continue;
      if (!matchingTxns(p).length) continue;
      const left = yearsLeft(p);
      if (left == null) { noLease++; continue; }   // freehold / unknown
      counts[Math.min(bars - 1, Math.floor(left / LEASE_BUCKET))]++;
    }

    if (el.leaseFh) {
      el.leaseFh.hidden = noLease === 0;
      el.leaseFh.textContent = `+${noLease} freehold`;
      // Three kinds of property land here: freehold, a lease measured in
      // centuries (PERPETUAL_YEARS), and one whose tenure the source never
      // states. The tooltip names all three rather than calling them all
      // freehold, which the chip's own short label has to.
      el.leaseFh.title =
        `${noLease} propert${noLease === 1 ? "y is" : "ies are"} not on this scale `
        + "— freehold, a lease measured in centuries, or a tenure the source "
        + "doesn't state. All of them pass any minimum";
    }

    const peak = Math.max(...counts);
    if (!peak) {
      el.leaseHist.innerHTML = "";
      el.leaseHist.setAttribute("aria-label", "No properties to show a lease distribution for");
      return;
    }

    // Floor the gutter so a wide band count can never invert the bar: the
    // perpetuity fix above removes the known cause, but an attribute that
    // throws in the console is not worth leaving one datum away from.
    const w = 100 / bars;
    const gutter = Math.min(0.7, w / 4);
    el.leaseHist.innerHTML =
      `<svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">` +
      counts.map((n, i) => {
        const lo = i * LEASE_BUCKET;
        const h = n ? Math.max(3, (n / peak) * 100) : 0;
        // A bar is "kept" when its whole bucket clears the minimum.
        const kept = lo + LEASE_BUCKET > state.minLease;
        return n === 0 ? "" : `<rect class="lh-bar${kept ? "" : " is-out"}"
          x="${(i * w + gutter / 2).toFixed(2)}" width="${(w - gutter).toFixed(2)}"
          y="${(100 - h).toFixed(2)}" height="${h.toFixed(2)}"
          data-min="${lo}"><title>${lo}–${lo + LEASE_BUCKET - 1} years: ${n} propert${
            n === 1 ? "y" : "ies"}</title></rect>`;
      }).join("") + `</svg>`;

    const total = counts.reduce((a, b) => a + b, 0);
    el.leaseHist.setAttribute("aria-label",
      `Lease remaining across ${total} propert${total === 1 ? "y" : "ies"}, `
      + `${LEASE_BUCKET}-year bands from 0 to ${max}`
      + (noLease ? `, plus ${noLease} freehold, perpetual or unstated` : ""));

    // Clicking a bar sets the minimum to that band — the histogram is the
    // thing you're aiming at, so let it be the target.
    for (const rect of el.leaseHist.querySelectorAll(".lh-bar")) {
      rect.addEventListener("click", () => {
        state.minLease = +rect.dataset.min;
        el.minLease.value = String(state.minLease);
        syncLeaseUI();
        applyFilters();
      });
    }
  }

  function syncLeaseUI() {
    const max = state.leaseMax || 99;
    el.leaseLabel.textContent =
      state.minLease > 0 ? `${state.minLease}+ years` : "Any";
    el.leaseFill.style.width = (state.minLease / max) * 100 + "%";
  }

  /** Re-render everything the filters scope, and keep the badge honest. */
  function applyFilters() {
    updateModelCounts();
    renderLeaseHistogram();
    syncFilterBadge();
    renderMarkers();
    refreshDetailViews();
  }

  /** Re-read whatever detail view is open. Both filter paths call this, so
   *  neither can refresh the drawer and forget the panel — which is exactly
   *  how Reset came to leave stale numbers on screen, twice. */
  function refreshDetailViews() {
    if (state.selectedId) {
      // The selected property may no longer pass the filters.
      const still = visibleProperties().some((p) => p.id === state.selectedId);
      still ? renderPanel() : closePanel();
    }
    // Comparison is scoped by the filters too. The selection itself is
    // deliberately kept — a filter that hides a compared property shows an
    // empty column rather than dropping the choice.
    if (state.compareMode) renderCompare();
    // The catchment table is built from visibleProperties() and their median
    // psf, so it goes stale on every filter and period change exactly like the
    // other two. Every view that reads the filters must be refreshed here —
    // this list has been the source of the same bug twice already.
    if (state.schoolPicks.length) renderSchoolPanel();
    // The updates feed is scoped by the filters too, as of §13.10's revision —
    // it was deliberately outside this list when it answered "what arrived"
    // alone. Only worth rendering while it is open; the badge is unfiltered
    // and needs no refresh.
    if (state.newsOpen) renderNews();
  }

  const filtersOpen = () => getComputedStyle(el.moreFilters).display !== "none";

  /** Reads the row's actual rendered state rather than tracking its own, so
   *  the CSS default and an explicit toggle can never disagree. */
  function toggleMoreFilters() {
    const next = !filtersOpen();
    document.body.classList.toggle("filters-open", next);
    document.body.classList.toggle("filters-closed", !next);
    el.moreToggle.setAttribute("aria-expanded", String(next));
    // The row changes the header's height, so the map box changed size — but
    // no window resize fired, and Leaflet caches its size.
    if (map) {
      map.invalidateSize({ animate: false });
      updateLabels();
    }
  }

  function syncFiltersAria() {
    el.moreToggle.setAttribute("aria-expanded", String(filtersOpen()));
  }

  /** Chips come from the data, so the watchlist can change without touching
   *  the markup. Built once; only the counts are rewritten afterwards, so
   *  clicking never rebuilds the row underneath the pointer. */
  function buildModelChips() {
    const all = new Set();
    for (const p of state.properties) {
      const m = modelOf(p);
      if (m) all.add(m);
    }
    state.allModels = [...all].sort((a, b) => a.localeCompare(b));
    if (state.allModels.length < 2) return;      // nothing to choose between

    el.modelChips.innerHTML =
      `<button type="button" class="chip is-on" data-model="" aria-pressed="true">All</button>` +
      state.allModels.map((m) =>
        `<button type="button" class="chip" data-model="${escapeHtml(m)}" aria-pressed="false"
           >${escapeHtml(m)}<span class="chip-count" data-count="${escapeHtml(m)}">–</span></button>`
      ).join("");

    for (const chip of el.modelChips.querySelectorAll(".chip")) {
      chip.addEventListener("click", () => toggleModel(chip.dataset.model));
    }
    updateModelCounts();
  }

  /** How many properties each model would give you *right now*.
   *
   *  Every other filter is applied, but the model selection itself is not —
   *  otherwise picking one model would zero every other chip and there would
   *  be nothing left to navigate by. This is the standard faceted-count rule:
   *  a chip's number is what you would get if you added it to the filters you
   *  already have. */
  function modelCounts() {
    const counts = new Map(state.allModels.map((m) => [m, 0]));
    for (const p of state.properties) {
      if (!passesProperty(p, "model")) continue;
      // Period, size and price live on transactions, so a property only
      // counts if at least one of its transactions survives them.
      if (!matchingTxns(p).length) continue;
      const m = modelOf(p);
      if (counts.has(m)) counts.set(m, counts.get(m) + 1);
    }
    return counts;
  }

  function updateModelCounts() {
    if (!state.allModels.length) return;
    const counts = modelCounts();
    for (const chip of el.modelChips.querySelectorAll(".chip[data-model]")) {
      const model = chip.dataset.model;
      if (!model) continue;                       // the "All" chip carries none
      const n = counts.get(model) ?? 0;
      const span = chip.querySelector(".chip-count");
      if (span) span.textContent = String(n);
      // Dimmed, not disabled: it stays selectable so the empty state explains
      // itself rather than the chip just refusing to respond.
      chip.classList.toggle("is-zero", n === 0);
      chip.title = n === 0
        ? `${model} — nothing matches the other filters`
        : `${n} propert${n === 1 ? "y" : "ies"} with the current filters`;
    }
  }

  function toggleModel(model) {
    if (!model) {
      state.models.clear();                      // the "All" chip
    } else if (state.models.has(model)) {
      state.models.delete(model);
    } else {
      state.models.add(model);
    }
    syncModelChips();
    applyFilters();
  }

  function syncModelChips() {
    for (const chip of el.modelChips.querySelectorAll(".chip")) {
      const m = chip.dataset.model;
      const on = m ? state.models.has(m) : state.models.size === 0;
      chip.classList.toggle("is-on", on);
      chip.setAttribute("aria-pressed", String(on));
    }
  }

  function setSource(source) {
    state.source = source;
    // Scoped to the source group: a bare ".chip" also matches the model chips,
    // whose dataset has no `source`, so `undefined === undefined` lit every
    // one of them up and set the source to undefined.
    for (const chip of el.sourceChips.querySelectorAll(".chip")) {
      const on = chip.dataset.source === source;
      chip.classList.toggle("is-on", on);
      chip.setAttribute("aria-pressed", String(on));
    }
    if (state.selectedId) {
      const prop = state.properties.find((p) => p.id === state.selectedId);
      if (prop && source !== "ALL" && prop.source !== source) closePanel();
    }
    syncFilterBadge();
    updateModelCounts();
    renderLeaseHistogram();
    renderMarkers({ fit: true });
    // This is the one filter path that doesn't go through applyFilters, and
    // Reset ends here — without this the open detail views keep showing the
    // numbers from before the reset.
    refreshDetailViews();
  }

  /** Switch which series the whole map reads.
   *
   *  Modelled on `setSource`, and like it this is a filter path that does not
   *  go through `applyFilters` — so it has to do the same five things by hand
   *  and finish at `refreshDetailViews()` (§7, §12.3), or an open panel keeps
   *  showing sale figures under a rent heading. */
  function setBasis(next) {
    if (next !== "sale" && next !== "rent") return;
    state.basis = next;
    state.thresholds = state.thresholdsBy[next] || [];

    for (const chip of el.basisChips.querySelectorAll(".chip")) {
      const on = chip.dataset.basis === next;
      chip.classList.toggle("is-on", on);
      chip.setAttribute("aria-pressed", String(on));
    }

    syncValueFilters();
    renderLegend();
    syncFilterBadge();
    updateModelCounts();
    renderLeaseHistogram();
    // Refit: rent coverage is a different set of properties from sales, and
    // keeping the old viewport can leave the map parked over blank ground.
    renderMarkers({ fit: true });
    refreshDetailViews();
  }

  /** Size, price and storey all describe a sale. A rent point carries none of
   *  the three — it is a date, a psf and a count — so in rent mode the inputs
   *  are disabled and told why rather than left live and quietly ignored: an
   *  input that accepts a number and changes nothing is worse than one that is
   *  visibly off. */
  function syncValueFilters() {
    const off = isRent();
    for (const input of VALUE_INPUTS) {
      input.disabled = off;
    }
    for (const node of document.querySelectorAll(".filter--value")) {
      node.classList.toggle("is-off", off);
    }
    if (el.valueNote) el.valueNote.hidden = !off;
    // The two notes share one slot and are mutually exclusive: banding only
    // matters while storey is something you can filter on.
    if (el.storeyHint) el.storeyHint.hidden = off;
  }

  function resetView() {
    // Back to how the page opens, which is the default period — not the full
    // range. "Reset" means "as I found it".
    state.startIdx = defaultStartIdx();
    state.endIdx = state.months.length - 1;
    state.minLease = 0;
    state.models.clear();
    syncModelChips();
    for (const [key, input] of VALUE_FILTERS) {
      state[key] = null;
      input.value = "";
    }
    el.minLease.value = "0";
    syncLeaseUI();
    syncRangeUI();
    syncPresets();
    // Back to sale first: it owns the colour scale, the legend and whether the
    // value filters are live, and setSource below does the single re-render.
    state.basis = "sale";
    state.thresholds = state.thresholdsBy.sale || [];
    for (const chip of el.basisChips.querySelectorAll(".chip")) {
      const on = chip.dataset.basis === "sale";
      chip.classList.toggle("is-on", on);
      chip.setAttribute("aria-pressed", String(on));
    }
    syncValueFilters();
    renderLegend();
    setSource("ALL");                 // renders and refits
  }

  // ── boot ──────────────────────────────────────────────────────────────

  async function boot() {
    initMap();

    let data;
    try {
      const res = await fetch("data.json", { cache: "no-cache" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      data = await res.json();
    } catch (err) {
      el.meta.textContent = "Could not load data.json — run `python -m ingest.run` first.";
      console.error(err);
      return;
    }

    state.properties = (data.properties || []).filter((p) => p.txns && p.txns.length);
    state.generatedAt = data.generated_at ? data.generated_at.slice(0, 10) : null;

    if (!state.properties.length) {
      el.meta.textContent = "No transactions yet — add properties to config/watchlist.yaml.";
      return;
    }

    const months = new Set();
    const allPsf = [];
    const allRent = [];
    for (const p of state.properties) {
      p.txns.sort((a, b) => a.date.localeCompare(b.date));
      for (const t of p.txns) {
        months.add(t.date);
        if (t.psf != null) allPsf.push(t.psf);
      }
      if (p.rents) {
        p.rents.sort((a, b) => a.date.localeCompare(b.date));
        for (const r of p.rents) if (r.psf != null) allRent.push(r.psf);
      }
    }
    state.months = [...months].sort();

    // One scale per basis, both computed from the whole dataset and then held
    // fixed. Switching basis legitimately changes what a colour means — which
    // is exactly why the legend title changes with it — but moving the time
    // slider still must not.
    //
    // The time axis stays the sale months throughout. Rents start in 2021 and
    // URA's are quarterly, so a rent-only axis would resize the slider under
    // the reader every time they flipped the toggle; instead the early years
    // simply hold no rent, which the empty state says out loud.
    state.thresholdsBy = {
      sale: buildThresholds(allPsf),
      rent: buildThresholds(allRent),
    };
    state.thresholds = state.thresholdsBy[state.basis];

    const last = state.months.length - 1;
    for (const input of [el.rangeStart, el.rangeEnd]) input.max = String(last);
    state.startIdx = defaultStartIdx();
    state.endIdx = last;

    // Cap the lease slider at the longest lease actually present, so the top
    // of the track isn't dead travel. Freehold contributes no bound.
    const leases = state.properties.map(yearsLeft).filter((v) => v != null);
    state.leaseMax = leases.length
      ? Math.max(5, Math.ceil(Math.max(...leases) / 5) * 5)
      : 99;
    el.minLease.max = String(state.leaseMax);

    renderLegend();
    syncValueFilters();
    buildModelChips();
    renderLeaseHistogram();
    buildPresets();
    syncRangeUI();
    syncPresets();
    syncLeaseUI();
    syncFilterBadge();
    syncFiltersAria();
    renderMarkers({ fit: true });

    el.rangeStart.addEventListener("input", onRangeInput);
    el.rangeEnd.addEventListener("input", onRangeInput);
    for (const input of VALUE_INPUTS) {
      input.addEventListener("input", readValueFilters);
    }
    el.minLease.addEventListener("input", onLeaseInput);
    el.moreToggle.addEventListener("click", toggleMoreFilters);
    el.schoolsToggle.addEventListener("click", toggleSchools);
    el.landToggle.addEventListener("click", toggleLand);
    el.compareToggle.addEventListener("click", toggleCompare);
    el.compareClear.addEventListener("click", clearCompare);
    el.compareClose.addEventListener("click", toggleCompare);
    el.compareSearch.addEventListener("input", onSearchInput);
    el.compareSearch.addEventListener("keydown", onSearchKey);
    for (const chip of el.cmpModeChips.querySelectorAll(".chip")) {
      chip.addEventListener("click", () => setMeasure(chip.dataset.cmpmode));
    }
    el.compareSearch.addEventListener("blur", () => setTimeout(hideResults, 120));
    renderCompare();
    el.reset.addEventListener("click", resetView);
    el.panelClose.addEventListener("click", closePanel);
    el.scrim.addEventListener("click", () => {
      if (state.newsOpen) return setNews(false);
      closePanel();
    });
    el.newsToggle.addEventListener("click", () => setNews(!state.newsOpen));
    el.newsClose.addEventListener("click", () => setNews(false));
    for (const chip of el.newsRangeChips.querySelectorAll(".chip")) {
      chip.addEventListener("click", () => setNewsRange(chip.dataset.newsrange));
    }
    for (const chip of el.newsSourceChips.querySelectorAll(".chip")) {
      chip.addEventListener("click", () => setNewsSource(chip.dataset.newssource));
    }
    for (const chip of el.sourceChips.querySelectorAll(".chip")) {
      chip.addEventListener("click", () => setSource(chip.dataset.source));
    }
    for (const chip of el.basisChips.querySelectorAll(".chip")) {
      chip.addEventListener("click", () => setBasis(chip.dataset.basis));
    }
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      if (state.newsOpen) return setNews(false);
      if (!el.panel.hidden) closePanel();
    });
    // Dark mode uses its own colour steps, so the chart is rebuilt rather than
    // inheriting a filtered version of the light one.
    matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
      renderMarkers();
      // Parcel colours were baked into the canvas at draw time, and dark mode
      // has its own steps rather than a filtered version of the light ones.
      renderLand();
      renderLandLegend();
      if (state.selectedId) renderPanel();
    });
    addEventListener("resize", () => {
      map.invalidateSize({ animate: false });
      syncFiltersAria();
    });

    // Optional layer: an older deploy, or a run with --skip-schools, simply
    // has no schools.json. Hide the control rather than erroring.
    try {
      const res = await fetch("schools.json", { cache: "no-cache" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      state.schools = (await res.json()).schools || [];
    } catch (err) {
      console.warn("no schools.json — school layer disabled", err);
    }
    if (!state.schools.length) {
      el.schoolsToggle.hidden = true;
    } else {
      el.schoolsToggle.title =
        `Show ${state.schools.length} primary schools and their P1 distance rings`;
    }

    // Fetched at boot rather than on first open: it is ~66 KB gzipped, and
    // the badge — "12 new sales since Monday" — is the reason the control is
    // worth having. A lazy fetch would leave it blank until clicked.
    try {
      const res = await fetch("updates.json", { cache: "no-cache" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      state.news = await res.json();
    } catch (err) {
      console.warn("no updates.json — what's new disabled", err);
    }
    if (state.news && (state.news.batches || []).length) syncNewsBadge();
    else el.newsToggle.hidden = true;

    // HEAD, not GET: this only decides whether the button is worth showing,
    // and the file itself is ~3.8 MB that most visits never open.
    try {
      const res = await fetch("masterplan.json", { method: "HEAD" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch (err) {
      console.warn("no masterplan.json — land-use layer disabled", err);
      el.landToggle.hidden = true;
    }
  }

  boot();
})();
