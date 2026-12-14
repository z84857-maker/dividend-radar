# Dividend Radar

Screen a U.S. watchlist for regular dividends, inspect payout coverage and payment history, and follow changes in each company's ranking. This is a research tool. Scores are based on configured rules and do not predict future distributions.

## Run locally

Use Node.js 20 or later. No dependency installation or build is needed. Run `npm start` or double-click `Start Dividend Radar.command` on macOS. Open http://localhost:3000. Use `PORT=8080 npm start` for another port.

Demo mode uses synthetic data. Open a ticker to see its dividend history. Use Watchlist to change coverage and Method to edit the five weights. Sources shows missing or retained data. What changed explains daily moves and Track record follows saved dividend picks.

For live mode set `DATA_MODE=live` and `SEC_USER_AGENT` with your name and contact email in a private `config/settings.env` or `.env`. Restart the server. SEC EDGAR supplies financials and disclosures. Nasdaq and Yahoo are unofficial data sources. An optional `FMP_API_KEY` enables FMP. Data may be delayed or incomplete. Estimates and filing quarter ends are labeled separately from ex-dividend dates. An optional `ANTHROPIC_API_KEY` enables generated explanations. Rules produce summaries by default.

- `npm test` runs offline scenarios and a temporary demo server.
- `npm run refresh` updates the current mode. The running server also refreshes after the close at 16:45 Eastern by default. Set `DAILY_REFRESH_ET` to change the time or `SCHEDULER=off` to disable it.
- `DATA_MODE=demo npm run demo:advance -- 2` advances up to two sessions toward the latest completed session.
- `npm run reset` removes the current mode's rankings, pick history and snapshots. Watchlist and weight settings are shared between modes and retained. Use a temporary `DATA_DIR` for experiments.

## Analyze valuation

On the local dividend screen find LMT and choose **Analyze valuation**. In demo mode the ranking is synthetic, while this case uses the separate December 11, 2026 live screen. Lockheed Martin ranked first there and met the operating company and three-year history requirements. Only LMT has reviewed inputs. The static website stays dividend-only.

- The case uses the FMP closing price captured by the app, three fiscal years of SEC statements and the Q3 balance sheet. The [FY2025 release](https://news.lockheedmartin.com/2026-01-29-Lockheed-Martin-Reports-Fourth-Quarter-and-Full-Year-2025-Financial-Results) corroborates sales and operating profit. The [October closing](https://news.lockheedmartin.com/2026-10-26-Lockheed-Martin-Closes-Ultra-Maritime-Acquisition) is outside the balance sheet. No pro forma adjustment is included.
- The model holds margins, effective tax and reinvestment ratios at three-year means by default. It treats FY2025 as the annual starting run rate and discounts five forward periods at year-end. Terminal cash flow grows year-five UFCF directly. The bridge deducts accrued pension liabilities at book value and uses October 19 common shares.
- Try `GET /api/valuation/LMT?wacc=0.08`. Rates are decimals. The reverse solver scans growth from −30% to +50% at half-point intervals and bisects the first sign change. It reports a verified match or an unavailable result. Extreme inputs can produce negative values or multiple roots. Sensitivities vary one input at a time and narrow shocks near the terminal spread limit.
- The app always serves the dated case offline. A new ranking or price does not roll forward the model. Run `node scripts/check-valuation.js` to reconcile 41 inputs against six SEC filings. Immutable filings use the disk cache first and require a configured SEC_USER_AGENT on cache miss. Add `--screen` only with the matching December 11 live data directory to verify the saved rank, price and timestamps. The check never writes model inputs or calls FMP.

## Scoring

### Dividend picks (default weights 10 / 25 / 25 / 20 / 20)

| Factor | Points | Rule |
|---|---|---|
| Yield | 10 | Annualized regular dividend (latest regular payment × frequency) ÷ latest price; 0% → 0, ≥5% → full. Payments classified as special are excluded. Provider labels and inferred classifications can be incomplete. The app shows whether a yield change came from a **higher dividend, a lower share price, or both** (log decomposition vs. one year ago). |
| Payout | 25 | Half on dividends ÷ net income, half on dividends ÷ FCF (TTM). Each: ≤50% → full, ≥100% → 0. A zero or negative denominator earns 0 and is flagged "ratio undefined". |
| Free cash flow | 25 | OCF − capex. 20% for positive TTM FCF; 40% for FCF ÷ dividends (1× → 0, 2× → full); 40% for the 3-year FCF trend. Cash left after dividends is shown. |
| Track record | 20 | Consecutive years of regular payments ÷ 25. Multiplied by 0.4 for a cut within 3 years, 0.7 for a cut within 10 years, 0.25 for a suspension within 10 years. |
| Dividend growth | 20 | 1-, 3- and 5-year CAGR of the split-adjusted regular run-rate, weighted 20/40/40; 0% → 0, ≥10%/yr → full. |

Only nonfinancial operating companies are ranked. Banks, REITs and insurers are listed separately until sector metrics (CET1, AFFO, etc.) are added.

## Track record

Entry is the close of the first trading session after publication. Stock and SPY returns use matching sessions and split-adjusted prices with cash dividends added once after entry, without reinvestment. Missing prices or dividend data can prevent measurement. The app tracks returns since entry and fixed windows of one, three and five years.

See [the feature map](docs/FEATURE-MAP.md) for routes, commands and archived functionality.

## Credits

The design borrows ideas from these MIT-licensed projects (no code copied verbatim):

- [dackclup/quantrank](https://github.com/dackclup/quantrank): XBRL tag fallback chains, refreshing after each trading day, and showing nothing rather than a confident wrong number.
- [tradermonty/claude-trading-skills](https://github.com/tradermonty/claude-trading-skills): excluding special dividends only on explicit labels, and FMP endpoint handling.
- The five-factor dividend framework: will it pay → can it afford to → is the cash real → has it always paid → does it keep raising it.

### Public snapshot

GitHub Actions uses [New York scheduling](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#onschedule). Weekday targets are hourly from 9:37 am through 4:37 pm ET, then 6:37, 8:37 and 10:37 pm. Saturday and Sunday each get one 11:13 am ET trigger to allow 84 minutes for scheduler delays before the 12:37 pm target. [GitHub Actions can delay or drop scheduled runs](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule). Market status describes the snapshot. Extend the [NYSE calendar](https://www.nyse.com/trade/hours-calendars) in `src/calendar.js` beyond 2027.

Rankings and returns use completed sessions. Server startup rebuilds on a new close, missing state or data-version change. The static export checks EDGAR independently, including holidays. It scans up to six recent 8-K or 8-K/A filings per company within 30 days for Items 2.02, 7.01 and 8.01. Earnings come from Item 2.02. Dividend mentions are excerpts from filing text or the first matching HTML Exhibit 99. They can include historical or conditional statements. Coverage depends on filing timing, document format and wording. The linked SEC index contains the original documents.

HTTP budgets for 32 companies and SPY, before retries unless noted. The workflow logs actual attempts separately for startup and export.

- Warm export makes 32 SEC submissions checks, plus a weekly ticker map and 2–3 requests per uncached filing (30-day document cache). Startup on a cold daily refresh adds 32 company facts, one XOM predecessor and up to 32 submissions checks plus supporting documents for up to six filings per company. SEC requests including retries are spaced by 150 ms, below the [10 per second ceiling](https://www.sec.gov/about/developer-resources).
- Open-market export makes up to 32 Yahoo chart requests, at most 224 on a normal scheduled trading day. Quotes stop on HTTP 429. Closed exports make none. Export makes zero FMP, Nasdaq or Anthropic calls.
- Daily startup requests 33 histories and up to 33 dividend histories (72-hour cache). Each goes through optional FMP, Nasdaq and then Yahoo as needed. Successful cached responses cover repeated pick lookups. Uncached historical picks or failures can add two lookups per distinct pick ticker. FMP and Nasdaq allow two retries per lookup here, Yahoo one. Nasdaq and Yahoo have no guaranteed free quota for these unofficial endpoints.
- Pages disables Anthropic. Only first attempts save data and use FMP. A missing or invalid ledger, or a cache older than the preceding workflow run, starts a 24-hour Nasdaq/Yahoo-only cooldown. With a continuous cache history Pages budgets 100 FMP attempts per rolling day including retries against [250/day on Basic](https://site.financialmodelingprep.com/developer/docs/pricing). This local ledger cannot account for other users of the key. Monitor the account's separate 500 MB trailing 30-day bandwidth allowance.
