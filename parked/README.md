# Dividend Radar

A research dashboard for U.S. stocks that ranks companies with transparent, published rules and explains the results in plain English. Every pick shows its score breakdown, the underlying numbers, sources and timestamps.

| Tab | Horizon | Question |
|---|---|---|
| **Market** | — | What state is the overall market in, and what has typically followed similar conditions? |
| **Short-term** | 1–8 weeks | Which stock has the best setup ahead of an upcoming event? |
| **Long-term** | 3–5 years | Which company is the strongest long-term candidate? |
| **Emerging** | 3–10 years | Which industries and companies could grow substantially? |
| **Dividends** | — | Which dividend stocks best combine yield, safety and growth? |

The app also has stock pages with analyst-level detail (valuation multiples, reverse DCF sensitivity, ROIC, beta, five years of SEC financials), a watchlist editor, a "What changed" feed, and a track record that measures every pick against the S&P 500.

Each tab opens with a short plain-English summary and a glossary, so readers new to investing can follow along.

> **Research tool, not investment advice.** Scores come only from the rules in `config/scoring.json`. AI (optional) writes summaries but never changes a score. Past patterns do not guarantee future results.

## Data sources (all free)

| Data | Source | Key needed |
|---|---|---|
| Financial statements, dividend history, 8-K events, late-filing notices, filing-mention counts | SEC EDGAR | No (contact email only) |
| Daily prices and recent dividends | Financial Modeling Prep free plan, falling back to Nasdaq.com and then Yahoo Finance (both unofficial) | Optional free FMP key |
| VIX, yield curve, high-yield credit spreads | FRED (St. Louis Fed) | No |

The free FMP plan covers only some symbols and about 5 recent dividends per stock. The app fills the gaps from Nasdaq.com and from SEC dividend history, with splits handled.

## Run it

Requires **Node.js 20+**. There are no npm dependencies.

```bash
cd dividend-radar
npm start            # → http://localhost:3000  (demo mode, synthetic data)
npm test             # 16 tests, including the 4 required verification scenarios
```

Other commands:

```bash
npm run refresh          # daily rankings refresh (short, long, dividend)
npm run refresh:themes   # emerging-theme scan
npm run refresh:all      # both
npm run demo:advance -- 5   # demo only: move the demo clock forward 5 trading days
npm run reset            # wipe data/state.json + data/snapshots.json
PORT=8080 npm start      # different port
```

### Demo mode

Demo mode starts automatically when no API keys are set. Every page carries a striped **DEMO DATA** banner. The numbers come from archetypes and are **not** real company figures.

- The demo clock starts 15 trading days before today. Each **Refresh → Rankings** moves it forward one trading day.
- Scripted events fire on demo days 2–6 so the change feed has something to show:
  - NKE cuts its dividend 50%
  - CAT beats and raises guidance
  - LMT files an 8-K Item 1.01 contract
  - PEP falls 16% with its dividend unchanged (yield rises, coverage doesn't)
  - ABBV misses and lowers guidance
- Theme evidence in demo mode is labeled as a placeholder. Each item links to a real SEC full-text search for the theme's keywords.

---

## Connect live data

**Free (no accounts):** create `config/settings.env` (or `.env`) with
```
DATA_MODE=live
SEC_USER_AGENT="Your Name you@example.com"
```
Financials and filings then come from SEC EDGAR, and prices, dividends and splits from Yahoo Finance's unofficial chart endpoint. Yahoo doesn't label special dividends, so payments of 2.5× the regular amount or more are marked "likely special". Upcoming earnings dates are estimated (last 8-K Item 2.02 + 91 days, labeled speculative), and EPS surprise is unknown. Late-filing notices (NT 10-Q/10-K) show as red flags.

**Upgrade (free FMP account):** add `FMP_API_KEY` to get FMP prices, real earnings dates and EPS estimates.

Switching modes clears the old rankings and picks automatically.

### Details

1. `cp .env.example .env`, then set:
   - `DATA_MODE=live`
   - `FMP_API_KEY` from [Financial Modeling Prep](https://site.financialmodelingprep.com/developer/docs). It supplies prices, dividends with split adjustment, profiles, earnings calendar and surprises, and news. The free tier is about 250 calls/day, enough for a ~30-stock watchlist refreshed once a day; for larger universes use a paid plan.
   - `SEC_USER_AGENT="Your Name you@example.com"`. SEC EDGAR needs no key, but it [requires a descriptive User-Agent](https://www.sec.gov/os/accessing-edgar-data).
   - Optional: `ANTHROPIC_API_KEY` (and `ANTHROPIC_MODEL`) for AI summaries. Without it the app writes rule-based explanations and labels them **Rule-based**.
2. `npm run reset && npm start`

Live data sources:

- **SEC EDGAR XBRL company facts** for financial statements. TTM is computed as last fiscal year + current YTD − prior-year YTD.
- **SEC submissions** for 8-K events: Item 1.01 = major contract, 2.02 = earnings release, 2.05/2.06 = restructuring or impairment.
- **SEC full-text search** to count 10-K filings that mention each theme per year.
- Responses are cached in `data/cache/`.

The live connectors were written against the providers' documented formats. Their parsers are unit-tested with mocked responses, but they have **not yet run against the real APIs**. Check the first live refresh, and the Sources panel on a stock page, before relying on it.

### Scheduled refreshes

While the server runs, an in-process scheduler handles:

- **Daily rankings** after each U.S. trading day, at `DAILY_REFRESH_ET` (default 16:45 ET). Weekends and NYSE holidays are skipped; `src/calendar.js` has holidays through 2027.
- **Weekly themes** on `WEEKLY_THEMES_DAY` (default Saturday 10:00 ET), or whenever the scan is more than 7 days old.

If the server isn't always running, set `SCHEDULER=off` and use cron instead:

```cron
# Mon–Fri 16:50 New York time; Saturday 10:05 for themes
CRON_TZ=America/New_York
50 16 * * 1-5  cd /path/to/dividend-radar && npm run refresh >> data/refresh.log 2>&1
5 10 * * 6     cd /path/to/dividend-radar && npm run refresh:themes >> data/refresh.log 2>&1
```

The **Refresh** button in the header also runs either refresh on demand.

---

## How scoring works

A factor earns **weight × fraction**. The fraction comes from a linear ramp: the `zero` value earns 0, the `full` value earns 1. Scores are normalized to 100. Each category has a minimum score and required data. When no candidate meets both, the view shows **No qualifying pick**. Every bar shows its rule on hover, and the stock page shows the underlying figures.

### Dividend picks (default weights 10 / 25 / 25 / 20 / 20)

| Factor | Points | Rule |
|---|---|---|
| Yield | 10 | Annualized regular dividend (latest regular payment × frequency) ÷ latest price; 0% → 0, ≥5% → full. Specials are excluded, but only when the data labels them special. The app shows whether a yield change came from a **higher dividend, a lower share price, or both** (log decomposition vs. one year ago). |
| Payout | 25 | Half on dividends ÷ net income, half on dividends ÷ FCF (TTM). Each: ≤50% → full, ≥100% → 0. A zero or negative denominator earns 0 and is flagged "ratio undefined". |
| Free cash flow | 25 | OCF − capex. 20% for positive TTM FCF; 40% for FCF ÷ dividends (1× → 0, 2× → full); 40% for the 3-year FCF trend. Cash left after dividends is shown. |
| Track record | 20 | Consecutive years of regular payments ÷ 25. Multiplied by 0.4 for a cut within 3 years, 0.7 for a cut within 10 years, 0.25 for a suspension within 10 years. |
| Dividend growth | 20 | 1-, 3- and 5-year CAGR of the split-adjusted regular run-rate, weighted 20/40/40; 0% → 0, ≥10%/yr → full. |

Only nonfinancial operating companies are ranked. Banks, REITs and insurers are listed separately until sector metrics (CET1, AFFO, etc.) are added.

**Long-term:** revenue growth, operating margin level and trend, FCF margin, net debt ÷ FCF, gross-margin level and stability (moat proxy), ROIC, and a reverse-DCF valuation that compares the growth the price implies with the growth actually achieved. Non-payers compete on the same base. A strong dividend (score ≥70) adds at most +5 points. Each finalist is compared with its peers.

**Short-term:** upcoming catalysts within 8 weeks, recent developments, the latest EPS surprise, 20/60-day return vs. the sector ETF, the volume trend, ATR volatility, and the market regime. Hard filters: $50M/day liquidity and 90 days of price history. A −10 penalty applies when the stock already ran ahead of its catalyst. Each pick shows its main downside risk and an invalidation level.

- An earnings date is **Confirmed** only when a company release or 8-K states it. A provider calendar date is **Estimated** however close it is, and earns 35% of the catalyst points.
- Developments come from 8-K filings: guidance raised or lowered (Item 2.02 text), material contracts (Item 1.01, material only if the stated value is ≥ 1% of revenue), contract terminations (1.02), restructuring (2.05), impairments (2.06), and late-filing notices (NT 10-Q/10-K). The disclosure text is read before a direction is assigned; filing metadata alone only marks a *possible* event worth 0 points. Negative events subtract points; ambiguous ones add nothing.
- The filing, the press release and news coverage of one event are merged into one event with several sources.
- Events published after the ranking date are ignored. The stock page and "What changed?" show each matched event, its source and its exact point contribution. Windows and weights are in `config/scoring.json` → `shortTerm.rules`.

**Emerging themes:** a theme is ranked only when at least **two independent publishers** have reported dated, primary-source evidence, each recorded with metric, value, unit, date, publisher and URL. Reprints of the same event (same `eventKey`) count once. SEC 10-K mention counts are divided by total 10-K volume and used only as a supporting signal (15% of the demand factor). Market size and company exposure stay **Unknown** until a source is added. Each company lists how it earns from the theme, its next milestone and its main execution risk. The weekly scan puts candidate themes in a **review queue**; a candidate is promoted only after it passes the same checks. If a scan fails, the last verified results stay up with the scan date and error.

Seeded themes (sources in `config/themes.json`): AI data-center power and cooling (DOE/LBNL 2024 report and 2025 update; Vertiv Q3 2026 results) and grid-scale energy storage (EIA Today in Energy, Mar 2025 and Aug 2026; BloombergNEF 2025 battery price survey).

## Data validation and eligibility

Every input a ranking depends on carries a status, its source, its observation date (last price bar or financial period end) and when it was fetched. Statuses: `ok`, `empty` (the provider answered with no records), `missing`, `stale`, `unavailable`, `invalid`, `rate_limited`. A rate-limited or failed dividend request is never read as "pays no dividend", and neither is a blank provider page (every field N/A), which is treated as invalid. Cached answers are re-checked before reuse. When no provider can answer for a dividend payer, dividends declared per share in the company's own 10-Q/10-K filings are used to verify payment (Q4 = annual − Q1–Q3), but only when the last four quarters are a regular pattern; bunched declarations would distort the yield, so those stocks stay "cannot verify". A stock whose filings show no dividends declared or paid for two years is confirmed as a non-payer. Those rows carry quarter-end dates rather than ex-dividend dates, so the stock page says so and they are never used in the track record. If the FMP earnings calendar is unavailable, SEC 8-K events are still used and the earnings-date points are simply not awarded.

Requests have a 15-second timeout and two retries with backoff (Retry-After is honored). A cached response is reused only within its freshness window and keeps its original timestamp. If a refresh fails for one input, the last good value is kept and shown as *retained* with its original date. If the benchmark or most prices fail, the whole refresh is rejected and the previous rankings stay up, flagged as stale.

Eligibility checks before a stock can be a finalist (thresholds in `config/scoring.json` → `eligibility`):

| Category | Required |
|---|---|
| Short-term | Current stock prices (≤ 2 trading days old), ≥ 90 days of history, current SPY prices, and a current sector-ETF series (no fallback to SPY) |
| Dividends | Current prices, a verified regular dividend from the provider within 200 days (SEC-derived historical estimates do not count), and payout/coverage financials for a period ending within 200 days |
| Long-term | Fundamentals for a period ending within 200 days, a balance sheet within 400 days, and a market cap. Debt is read from whichever standard labels the company uses (total, or noncurrent + current portion + short-term borrowings) on one date; if the latest quarter's debt is only in company-specific labels, the latest balance sheet with debt is used and disclosed. Unknown debt is missing, never zero |

Every ratio uses one period. Trailing-12-month figures are used only when every input's latest period ends on the same date; otherwise the latest common fiscal year is used for all of them, and the page says so. A newer fact (a share count, a price) cannot make old financials count as current.

Each view shows the market date and how many stocks were scanned, passed the data checks and were excluded, with the main reasons. The winner is labeled **Top-ranked on your watchlist**. The **Sources** page shows every input's status, date and source for every stock.

Live mode (`DATA_MODE=live`) without `SEC_USER_AGENT` is a configuration error shown at the top of every page; the app does not fall back to demo data. Demo and live data are stored separately (`data/demo/`, `data/live/`); the watchlist and weights are shared in `data/settings.json`. The old single-file layout is migrated automatically on first start.

## Track record methodology

- **Entry:** the close on the first trading session after the pick is published. The entry date, entry price and SPY's close on that same session are saved once and never changed. A refresh failure, a missing bar or the provider's rolling history window never resets an entry. A pick whose entry session has not arrived stays *pending*.
- **Older records:** entries saved by earlier versions are kept. They are checked against price history when possible; if they cannot be verified they are flagged, never replaced with a newer price.
- **Split-adjusted:** if the provider later restates prices for a split, the saved entry is rescaled by the detected split ratio.
- **Dividends:** cash dividends with ex-dates after entry are added once and not reinvested, for the stock and for SPY: return = (end price + dividends) ÷ entry − 1. Dividends are stored with the pick, so they survive after the provider's history window moves on.
- **Same sessions:** the stock and SPY are measured from the same entry session to the same end session. If either lacks a bar, or dividend data could not be loaded, the result says *unavailable*.
- **Windows:** 1, 4 and 8 weeks for short-term picks; 1, 3 and 5 years for long-term and dividend picks; plus return since entry. Each window is fixed once it matures. The page shows sample sizes and how many picks beat SPY. Picks that drop out of the rankings stay in the record. Demo picks never appear in live results.

## Valuation workspace (Valuation tab)

One question per company: **what would have to be true about this business for today's share price to make sense?**

**Which company.** The highest-ranked qualifying stock in the Dividends view that is an operating company (banks, insurers and REITs need different valuation methods and are skipped) with three fiscal years of SEC statements. An **Analyze valuation** button appears beside it in the rankings and on its stock page. The view shows its rank, ranking date, share price with source and fetch time, and the filing period used. Peers and acquisition targets are configured in `config/valuation.json`.

**Traceable data.** On start (and after each daily refresh) the app downloads SEC company facts for the company, three peers and three targets, then every filing document that supplies a figure. Each figure is searched in the document text, in the document's reporting scale, just after its line label, and the statement it sits under is recorded. Every input keeps the document title, URL, fiscal period, filing date, table/section, reported units, normalized value and verification result. Only filings filed on or before the valuation date are used. All share prices are closes on one common date. If retrieval fails, the last verified dataset stays up with its date. Inputs the filings don't support stay visibly missing. The view color-codes **Reported**, **Calculated** and **Assumption**.

**Model.** Three fiscal years of revenue, operating income, D&A, capital expenditures and operating working capital (current assets − cash − short-term investments − (current liabilities − current debt − short-term borrowings)). Five forecast years from trailing-twelve-month results:

- UFCF = operating income × (1 − tax) + D&A − capex − increase in operating working capital.
- Default margins, tax rate, D&A and capex are three-year averages. Working capital is held at its latest ratio to revenue. Revenue growth defaults to the historical CAGR, and each assumption shows the history it comes from.
- WACC uses CAPM with the 10-year Treasury on the valuation date (FRED DGS10), a bottom-up beta (peer median of Blume-adjusted two-year weekly betas, unlevered and relevered), a 5.0% equity risk premium (assumption) and the TTM interest rate on debt.
- Terminal value uses perpetual growth, and the model refuses a WACC at or below terminal growth.
- The equity bridge subtracts dated debt, after-tax accrued pension and noncontrolling interests, and adds cash. Value per share uses the latest cover-page share count.

**Reverse DCF.** Bisection finds the constant five-year revenue growth that reproduces the price, holding everything else fixed, and verifies the price is reproduced within one cent. If no rate in −20%…+40% works, the view explains why. Implied growth is compared with history and with three peers solved the same way. One-at-a-time sensitivities over stated ranges identify the most influential assumption, and a WACC × terminal-growth grid is shown. Every assumption is editable in the browser, which recalculates with the same `model.js` the server uses, and **Reset** restores the defaults.

**Acquisition pitch.** The company is treated as a hypothetical buyer:

- Buyer needs come from its 10-K and investor-relations releases.
- Three targets are compared on one price date: size, growth, margin, EV and multiples, with cited evidence of fit and one integration risk each.
- The recommendation rule ranks a customer relationship disclosed in a filing above product fit shown in press releases, then positive margin, then synergy headroom.
- Walk-away equity value = standalone value + PV of after-tax synergies − PV of integration costs − value the buyer keeps. A half-synergy case and the synergies needed to justify a typical 30% premium are shown.

**Earnings quality.** Standalone quarters are derived from year-to-date cash-flow statements:

- A quarter is flagged when net income rose and operating cash flow fell against the same quarter a year earlier.
- Flagged quarters are explained with the cash-flow working-capital lines (receivables, contract assets, inventories, payables, customer advances), pension contributions and disclosed one-time charges.
- Each flag is classified **timing** (the lines that absorbed cash returned at least half of it within three quarters), **persistent**, **one-time base effect** or **unresolved**.

**Exports** (`exports/`, regenerate with `scripts/export_all.sh` while the app runs; needs Python with `openpyxl`, `python-pptx`, LibreOffice, and `npm install --no-save pptxgenjs`):

| File | What it is |
|---|---|
| `LMT_valuation_model.xlsx` | Formula-driven model: Sources, Historical, Assumptions, DCF, Reverse DCF, Peers, Acquisitions, Earnings Quality, Audit (live checks) |
| `LMT_valuation_model_TEST_with_errors.xlsx` | Test copy with four documented errors (units in thousands, wrong share-count period, reversed working-capital sign, broken reference) and an Audit results sheet |
| `LMT_audit_report.json` | Deterministic findings (cell, expected relationship, observed discrepancy, correction, measured impact), AI explanations, precision and recall |
| `LMT_acquisition_pitch.pptx` | Five slides: objective, three-target comparison, preferred target, proposed price and walk-away ceiling, principal risk |
| `LMT_verification_report.md` | Web vs Excel agreement, files open, source links |

The auditor (`scripts/audit_workbook.py`) reads formulas from the workbook itself and values from a recalculated temporary copy, so it never alters the file it audits. Cells that only inherit an error are listed as affected, not counted as findings. Each error's impact is measured by recalculating a copy containing only that error. Explanations of financial impact come from an AI model: they are generated live with `ANTHROPIC_API_KEY`, otherwise the stored explanations Claude wrote for these findings are used and labeled.

**Limits.** The auditor's checks were written knowing the four error types, so its 100% precision and recall on the test copy show the checks work, not that they would catch every unknown error. Peer and target figures are from SEC structured data; three peers don't tag interest expense separately, so their cost of debt is the median of the others (labeled). Cash flows between the latest balance sheet and the valuation date are not modeled separately. Lockheed Martin's Ultra Maritime acquisition (closed Oct. 26, 2026, after the last balance sheet) is treated as value-neutral and disclosed. Synergy, premium and risk-premium inputs are analyst assumptions and are labeled as such everywhere.

## Website (read-only snapshot)

`node scripts/export_site.mjs http://localhost:3000 site` writes a static copy of the running app to `site/`: every page, the 37 stock pages and the valuation workspace (assumptions stay editable; the model runs in the browser). Settings, the watchlist and Refresh are disabled in this copy, and the Excel, test-copy and pitch links point to the files in this repository. Any static host can serve the folder.

## Customize

- **Watchlist:** use the in-app editor, or edit `config/watchlist.json` (32 tickers by default, including JPM and O to show separate evaluation).
- **Weights:** use the Method page (saved as overrides), or edit `config/scoring.json` (defaults and every threshold).
- **Discovery universe:** edit `config/themes.json` (6 themes, 17 companies by default).

## Verification (`npm test`)

43 tests, all with fictional fixtures (no network):

1. A falling share price raises dividend yield without changing payout or FCF coverage.
2. A dividend cut drops the stock from the #1 dividend spot and appears in "What changed?" with its drivers.
3. A non-dividend payer can take the long-term top spot with no penalty.
4. Missing data gives "No qualifying pick", with counts and exclusion reasons.
5. Stale prices exclude a stock from every category.
6. Stale cash flow hidden by newer revenue falls back to one fiscal year; a newer share count does not make old financials current.
7. Live mode without credentials is a configuration error.
8. A rate-limited dividend endpoint is reported as `rate_limited` and blocks dividend picks; it is not treated as "no dividend".
9. An empty dividend response is "no regular dividend".
10. An old pick whose entry is outside the history window keeps its entry and is flagged.
11. A missing SPY bar makes that window unavailable instead of comparing different sessions.
12. A split combined with a dividend: one split-adjusted basis, dividend counted once.
13. An unconfirmed earnings date within 21 days is Estimated and earns partial credit.
14. Duplicate 8-K coverage (filing, press release, news) counts as one event.
15. A catalyst published after the cutoff is ignored for scoring and the change feed.
16. A theme citing the same event twice does not reach two independent sources.

Also covered: retained data on a failed refresh, demo/live isolation, specials exclusion, negative denominators, bank/REIT separation, configurable weights, reverse DCF, the market outlook and the live parsers.

### What the tests do not verify

The tests run on fixtures. Against live sources, these need checking on a real refresh: FMP and Nasdaq response formats (they are unofficial or plan-limited and can change); SEC 8-K text classification on real filings (the guidance and contract patterns are keyword rules and will miss some wording); earnings-date announcements in exhibits with unusual formatting; and SEC full-text search counts used for theme attention.

## Layout

```
config/      watchlist.json · scoring.json · themes.json
src/
  server.js      HTTP API + static files + scheduler
  pipeline.js    fetch → score → rank → diff → explain → save picks → track performance
  scoring/       dividend.js · longTerm.js · shortTerm.js · themes.js   (pure functions)
  providers/     demo.js (synthetic) · live.js (SEC EDGAR + FMP) · catalysts.js (8-K events)
  net.js         fetch with statuses, timeouts, retries, cache windows
  eligibility.js category data checks
  catalysts.js   event classification, de-duplication, scoring
  performance.js locked entries, windows, benchmark comparison
  ai.js          optional Claude summaries; rule-based fallback
  calendar.js    NYSE trading days
  valuation/     dataset.js (SEC facts → traceable inputs) · verify.js (figures vs filing text) · model.js (DCF, reverse DCF; shared with the browser)
                 analysis.js · earningsQuality.js · acquisition.js · build.js (live retrieval on the machine with network access)
scripts/     export_workbook.py · audit_workbook.py · export_pitch.cjs · verify_valuation.py · export_all.sh
public/      index.html · app.js · valuation.js · styles.css   (no build step)
test/        scenarios.test.js
data/        settings.json · demo/ · live/ · cache/   (created at runtime)
```

## Credits

The design borrows ideas from these MIT-licensed projects (no code copied verbatim):

- [dackclup/quantrank](https://github.com/dackclup/quantrank): XBRL tag fallback chains, refreshing after each trading day, and showing nothing rather than a confident wrong number.
- [tradermonty/claude-trading-skills](https://github.com/tradermonty/claude-trading-skills): excluding special dividends only on explicit labels, and FMP endpoint handling.
- The five-factor dividend framework: will it pay → can it afford to → is the cash real → has it always paid → does it keep raising it.

## Known limits

- Live mode needs SEC access; FMP's free plan covers a limited set of symbols, and Nasdaq.com/Yahoo are unofficial fallbacks.
- 8-K classification uses keyword rules on the disclosure text. Unclear wording is left unscored rather than guessed.
- Bank and REIT dividend scoring isn't implemented yet; they are listed separately.
- The benchmark is SPY price plus dividends, a proxy for the S&P 500 total-return index.
- Theme market sizes and company exposure must be added with sources; the app never guesses them.
