# Two-minute walkthrough (valuation demo)

**Launch:** double-click `Start Dividend Radar.command` (or `npm start`), open http://localhost:3000. Live mode needs `config/settings.env` (see README). The valuation dataset builds in the background within a minute of starting; the exported files are in `exports/`.

All figures below are from the Dec 11, 2026 run (prices: closes on Dec 10, 2026).

| Time | Do | Say |
|---|---|---|
| 0:00 | Open **Dividends**. Point at the **Analyze valuation** button beside LMT (#1, score 87.8). | "The ranking is rule-based. The valuation picks the highest-ranked operating company — banks, insurers and REITs need a different model — with three years of SEC statements. Today that's Lockheed Martin." |
| 0:15 | Click **Analyze valuation**. | "One question: what has to be true about this business for $618.35 to make sense?" |
| 0:25 | Point at the four tiles. | "My base case is $658.54, 6.5% above the price. More useful is the reverse DCF: the price implies 4.1% revenue growth a year for five years, against 5.4% over FY2023–25. The market is pricing a slowdown, but not a collapse." |
| 0:45 | Scroll to the reverse-DCF peer table. | "Same method on the peers: GD implies 6.0%, L3Harris 6.8%, Northrop 11.2%. Lockheed is priced for the least growth of the group." |
| 0:55 | Point at **Most influential assumption: WACC**. | "±1 point of WACC moves value from $536 to $842 — that's the assumption to defend. It uses a bottom-up beta of 0.60 from peer regressions, a 4.93% ten-year Treasury and a 5% equity risk premium, which is an analyst choice and labeled as one." |
| 1:05 | Change **WACC** from 7.51 to 8.50. | "At 8.5% the value falls to $536.94 and the implied growth rises to 8.4% — the higher the discount rate, the more growth the price needs." Click **Reset**. |
| 1:20 | Click a revenue figure in **Historical financials**, then open **Sources and verification**. | "Every reported number links to the filing it came from and was found next to its line label in that document — 99 of 101. Nothing filed after the valuation date is used." |
| 1:35 | Open `exports/LMT_valuation_model_TEST_with_errors.xlsx`, sheet **Audit results**, row for Historical!G18. | "The test copy has four planted errors. Example: cash typed in thousands. The auditor finds the cell, states the relationship it should have — equal to Sources, $5,960 million — and measures the damage: value per share jumps from $658.54 to $2,098.62. It caught all 8 faulty cells with no false positives across 314 correct ones." |
| 1:55 | Close. | "What would change my mind: a higher cost of capital, or margins that don't recover from the 2024 program charges — those two drive most of the value." |

**What I chose and why**
- Margins, tax rate, D&A and capex: three-year averages. They smooth the 2024 classified-program losses without assuming they're gone.
- Working capital: held at its latest ratio. Fiscal-year-end values swing with contract billing.
- Beta: bottom-up. Lockheed's own two-year beta (0.37 raw) is unusually low, so a peer-based beta is more defensible.
- Pension: treated as debt after tax.
- Ultra Maritime ($3.45B, closed after the last balance sheet): treated as value-neutral, and disclosed.
