# Hallmark redesign Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Restyle and recompose the Dividend Radar UI as a dividend ledger in Hallmark's Ink theme, presentation only.

**Architecture:** Same three files in `public/`. New tokens and stylesheet in `public/styles.css`, markup tweaks inside the existing render functions of `public/app.js`, self-hosted Epilogue in `public/fonts/`, which `scripts/build-website.js` copies.

**Tech Stack:** Vanilla HTML, CSS, ES modules; `node --test`; Playwright (Chromium, WebKit) from a scratch folder for checks.

**Spec:** `docs/superpowers/specs/2026-12-11-hallmark-redesign-design.md`

## Global Constraints

- No change to `src/` financial logic, API shapes, routes, ids, handlers or `data-*` hooks.
- Numbers printed exactly as the API returns them, existing formatters unchanged.
- Keep `.flags .chip { white-space: normal; max-width: 100% }`, the one-line `@media (min-width: 900px)` sticky rule with `scroll-padding-top: calc(var(--header-h ...`, and `<link rel="stylesheet" href="styles.css" />` as the first stylesheet link.
- Red is never the only signal: every red mark sits beside words ("Cut", "Excluded", "missing").
- Teal and red pass 4.5:1 on their grounds in light and dark.
- `font-variant-numeric: tabular-nums` on all figures.

## Review Focus

- A ticker with no dividends or no score: empty states still read correctly.
- A 404 or 500 ticker: the state box and retry still render.
- 375 px width: no horizontal page scroll, tables scroll inside their wrapper.
- Dark mode via `prefers-color-scheme`: no light-only literal colours remain.
- Read-only static build: hidden write controls stay hidden and fonts load.

---

### Task 1: Fonts and builder

**Files:** Create `public/fonts/Epilogue-*.woff2`, `public/fonts/OFL.txt`. Modify `scripts/build-website.js`, `test/static-site.test.js`.

- [ ] Step 1: Test that the builder source copies `public/fonts` (assert `build-website.js` mentions `fonts`). Run `npm test`, expect FAIL.
- [ ] Step 2: Copy the fonts directory in the builder with `cpSync(join('public','fonts'), join(out,'fonts'), { recursive: true })`. Run `npm test`, expect PASS.
- [ ] Step 3: Commit.

### Task 2: Stylesheet

**Files:** Modify `public/styles.css`.

- [ ] Step 1: Hallmark stamp at line 1, Ink tokens for light and dark, `@font-face`, base, `overflow-x: clip` on html and body.
- [ ] Step 2: Header, nav, buttons, chips, ledger tables, figures, cards as ruled columns, chart, states, responsive.
- [ ] Step 3: `npm test` PASS (pinned rules intact). Commit.

### Task 3: Markup

**Files:** Modify `public/index.html`, `public/app.js`.

- [ ] Step 1: Brand mark and header markup; remove inline `style=` spacers in favour of classes; dashes in UI copy replaced; cuts carry text.
- [ ] Step 2: `npm test` PASS. Commit.

### Task 4: Browser checks and screenshots

- [ ] Step 1: Playwright script renders Dividends, KO, COST, JPM, Watchlist, Method at 375 and 1280, light and dark, in Chromium and WebKit; asserts no console errors, `scrollWidth <= innerWidth`, h1 not under the header. Saves `docs/screenshots/hallmark-*.png`.
- [ ] Step 2: sloplint, design-taste gate, impeccable detect; fix findings. Commit; push; PR.
