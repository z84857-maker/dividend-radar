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

**Short-term:** catalysts within 8 weeks (each labeled **Confirmed** or **Speculative**), the latest EPS surprise and guidance, 20/60-day return vs. the sector ETF, the volume trend, ATR volatility, and the market regime. Hard filters: $50M/day liquidity and 90 days of price history. A −10 penalty applies when the stock already ran ahead of its catalyst. Each pick shows its main downside risk and an invalidation level.

**Emerging themes:** cited evidence of demand (contracts, spending, adoption, investment, falling costs) with recency decay, plus growth in SEC filing mentions; scale from a sourced market size; and adoption risks. Each theme lists 2–4 companies with how they earn money, exposure (**Unknown** until you add a disclosed figure and its source), milestones, and valuation and execution risk. Edit `config/themes.json` to add sourced evidence.

## Customize

- **Watchlist:** use the in-app editor, or edit `config/watchlist.json` (32 tickers by default, including JPM and O to show separate evaluation).
- **Weights:** use the Method page (saved as overrides), or edit `config/scoring.json` (defaults and every threshold).
- **Discovery universe:** edit `config/themes.json` (6 themes, 17 companies by default).

## Verification (`npm test`)

1. A falling share price raises dividend yield without changing payout or FCF coverage; the driver reads "lower share price".
2. A dividend cut drops the stock out of the #1 dividend spot, applies the consistency penalty, and appears in the change feed with its drivers.
3. A non-dividend payer takes the long-term top spot with no penalty.
4. Missing data gives "No qualifying pick" in the short, long and dividend views.

There are also tests for specials exclusion, negative denominators, bank/REIT separation, configurable weights changing the ranking, pick return including dividends vs. the benchmark, reverse DCF, and the live-data parsers.

## Layout

```
config/      watchlist.json · scoring.json · themes.json
src/
  server.js      HTTP API + static files + scheduler
  pipeline.js    fetch → score → rank → diff → explain → save picks → track performance
  scoring/       dividend.js · longTerm.js · shortTerm.js · themes.js   (pure functions)
  providers/     demo.js (synthetic) · live.js (SEC EDGAR + FMP)
  ai.js          optional Claude summaries; rule-based fallback
  calendar.js    NYSE trading days
public/      index.html · app.js · styles.css   (no build step)
test/        scenarios.test.js
data/        state.json · snapshots.json · cache/   (created at runtime)
```

## Credits

The design borrows ideas from these MIT-licensed projects (no code copied verbatim):

- [dackclup/quantrank](https://github.com/dackclup/quantrank): XBRL tag fallback chains, refreshing after each trading day, and showing nothing rather than a confident wrong number.
- [tradermonty/claude-trading-skills](https://github.com/tradermonty/claude-trading-skills): excluding special dividends only on explicit labels, and FMP endpoint handling.
- The five-factor dividend framework: will it pay → can it afford to → is the cash real → has it always paid → does it keep raising it.

## Known limits

- Live mode needs FMP and SEC access. Earnings dates within 21 days are treated as confirmed; later ones are marked estimated.
- Guidance direction comes from the provider or the demo script. Pulling it from 8-K Item 2.02 text with AI is the natural next step.
- Bank and REIT dividend scoring isn't implemented yet; they are listed separately.
- The benchmark is SPY price plus dividends, a proxy for the S&P 500 total-return index.
- Theme market sizes and company exposure must be added with sources; the app never guesses them.
