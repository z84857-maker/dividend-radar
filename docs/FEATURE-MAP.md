# Dividend Radar feature map

The baseline is `c172493`. KEEP denotes active behavior. PARK denotes the original implementation archived in `parked/`. The archive contains the complete original source, including shared files, so the old modules can be restored together on a separate branch. It excludes credentials, runtime data and generated exports. The server serves only `public/` and its API. No active imports point into the archive.

## Pages and endpoints

| Decision | Page or route | Reason |
|---|---|---|
| KEEP | `/`, `/index.html`, `/app.js`, `/styles.css`, `#/dividends`, GET `/api/rankings/dividend` | Default screen shows five dividend factors, yield drivers, qualifying picks, exclusions, nonpayers and special sectors. |
| KEEP | Header ticker search, `#/stock/:ticker`, GET `/api/stock/:ticker` | Inspect payments, historical estimates, filing dates, payout and score details. |
| KEEP | Header banners and timestamps, GET `/api/state` | Distinguish live, synthetic, stale and failed dividend refreshes. |
| KEEP | `#/changes`, GET `/api/changes` | Explain dividend cuts, raises, eligibility and rank changes with sources. |
| KEEP | `#/performance`, GET `/api/picks` | Compare dividend picks with SPY including cash distributions over identical sessions. |
| KEEP | `#/sources`, GET `/api/sources` | Show missing, retained and stale dividend inputs. |
| KEEP | `#/watchlist`, POST `/api/watchlist` | Add, remove or reset the dividend screening universe. |
| KEEP | `#/method`, GET `/api/config`, POST `/api/weights` | Explain and adjust dividend weights or restore defaults. |
| KEEP | Refresh button, POST `/api/refresh` daily, demo POST `/api/reset` | Refresh dividend rankings or restart synthetic sessions. |
| PARK | `#/short`, GET `/api/rankings/short` | Trading catalysts, earnings calendar, momentum and sector ETF comparisons target short moves. |
| PARK | `#/long`, GET `/api/rankings/long` | Growth, peer, quality and reverse DCF rankings have a separate objective. |
| PARK | `#/market`, GET `/api/rankings/market` | Macro outlook, market weather, FRED and historical base rates forecast the broader market. |
| PARK | `#/emerging`, GET `/api/rankings/themes`, refresh scopes themes and all | Industry discovery, evidence queues, filing mentions and weekly scans cover another universe. |
| PARK | Former stock analyst panels, cross-category changes and performance windows | Price charts, trading events, analyst ratios, themes and non-dividend picks distract from payment history. |
| KEEP | `#/valuation/LMT`, GET `/api/valuation`, GET `/api/valuation/LMT` | Local, dated dividend leader case with filing checks and scenario controls. |
| PARK | `#/valuation`, `/valuation.js`, `/lib/model.js` | DCF, reverse DCF, peer analysis, sensitivities, earnings quality, acquisition cases and verification reports use separate models. |
| PARK | POST `/api/valuation/:ticker/refresh` | Subject selection, bundle building, analysis and automatic rebuilds serve valuation only. |
| PARK | `/exports/*`, `/static.js` and former multi-feature mirror | Spreadsheet, audit, pitch and snapshot downloads bypass the dividend dashboard. Existing files stay in place. |

## Execution and supporting code

| Decision | Entry point or component | Reason |
|---|---|---|
| KEEP | `Start Dividend Radar.command`, `npm start`, `src/server.js` | Launch the local dashboard and after-close scheduler. |
| KEEP | `npm run refresh`, `scripts/refresh.js daily` | Fetch, validate, rank and save dividend picks. |
| KEEP | `npm run demo:advance`, `scripts/refresh.js advance N` | Replay synthetic sessions including a dividend cut and price shock. |
| KEEP | `npm run reset`, `scripts/refresh.js reset` | Clear current mode snapshots and rankings while preserving settings. |
| KEEP | `npm test`, `test/scenarios.test.js`, `test/server.test.js` | Exercise financial logic, providers, persistence, HTTP behavior and legacy isolation. |
| KEEP | `src/scoring/dividend.js`, eligibility, pipeline, calendar, performance, util, scoring and watchlist JSON | Preserve rules, session dates, filing checks, screening and return calculations. |
| KEEP | Demo, live, Yahoo, SEC disclosure parsers, network, env, mode and store modules | Supply prices, payouts, split history, relevant filings and isolated persistence. |
| KEEP | `src/ai.js` | Summarize dividend picks and changes with a rules fallback. Scores stay deterministic. |
| PARK | `refresh:themes`, `refresh:all`, CLI themes/all, weekly scheduler | Each invokes industry discovery. |
| PARK | Short, long and theme scorers, market, analytics, theme JSON | Separate strategies need independent inputs and rules. |
| PARK | `src/valuation/*`, legacy valuation JSON, tests and walkthrough | Model building, verification and the LMT demo belong together. Shared SEC parser tests remain active. |
| PARK | `scripts/export_all.sh` | Orchestrates valuation downloads and report builds. |
| PARK | `scripts/export_workbook.py` | Generates the valuation workbook. |
| PARK | `scripts/audit_workbook.py` | Checks workbook formulas and generates error cases. |
| PARK | `scripts/verify_valuation.py` | Independently recalculates valuation results. |
| PARK | `scripts/export_pitch.cjs` | Generates the acquisition presentation. |
| PARK | `scripts/export_site.mjs` | Publishes the former multi-feature static snapshot. |
| KEEP | `Start Demo.command` | Opens the same dashboard with isolated synthetic data. |
| KEEP | `.github/workflows/website.yml`, `scripts/build-website.js` | Publish the read-only dividend dashboard and its JSON data after the daily refresh. |
