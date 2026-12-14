# Dividend valuation implementation plan

**Goal** Integrate one reproducible, filing-backed valuation into Dividend Radar.

**Architecture** Separate a reviewed point-in-time input ledger from a pure five-period model. Serve the calculation locally via the existing Node server. Keep source and synthetic screen dates distinct.

**Tech stack** Node 20+, ES modules, node:test, no app dependencies.

**Spec** Owner task task_4def68781017, parts 1–7. Respect AGENTS.md and preserve the website quota.

## Review focus

Prevent a future filing, a bad denominator, a mistaken cash flow sign, an unbracketed reverse target or a synthetic price from producing a plausible result.

### Ledger and engine
- [ ] In test/valuation.test.js exercise valuation(overrides) against the Dec 11 price, Sep bridge, historical OWC, five discounted flows and a reverse price within one cent. Test missing and invalid inputs.
- [ ] Run node --test test/valuation.test.js before implementation and confirm missing model.
- [ ] Create src/valuation-inputs.js with source records checked against cached SEC tables. Create src/valuation.js with bounded numeric inputs, DCF, bisection, peer comparisons and sensitivity ranges. Rerun tests and inspect sources.

### Local app
- [ ] Test GET /api/valuation, /api/valuation/LMT, invalid discounting and unknown tickers. Implement in src/server.js and verify isolated demo uses the real case separately.
- [ ] Review earnings, Excel, UI and acquisition branches. Integrate, exercise browser controls, confirm artifact renders, run npm test and check diffs before publishing one PR.
