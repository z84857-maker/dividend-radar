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
