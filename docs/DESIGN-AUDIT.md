# Design audit: Dividend Radar UI

Date: 2026-12-11. Scope: `public/index.html`, `public/app.js` and `public/styles.css` at `18ad561`, with the demo server running (`DATA_MODE=demo`). I checked every page in headless Chrome at 375 px and 1280 px. Method: the `impeccable` audit (Operate mode, refinement of the existing warm-paper look) and the system rules from `design-taste-frontend`: one button pair, one card style, one type scale, contrast, focus and 44 px touch targets. That skill's marketing-site rules (heroes, photography, one section per screen) don't apply to a working tool and were not used.

## Score before the pass

| Dimension | Score | Key finding |
|---|---|---|
| Accessibility | 1 | No focus styles, no skip link, unlabeled sliders and Remove buttons, factor bars carry no values for screen readers, muted text at about 3.4:1 |
| Performance | 3 | Small vanilla app. The only cost is a ticker page that renders 100+ history rows at once |
| Theming | 1 | Tokens exist, but there are 30+ hard-coded hex values and no dark mode |
| Responsive | 1 | The header takes half of a 375 px screen, and the ticker and Method pages scroll sideways (704 px and 494 px wide) |
| Implementation integrity | 2 | Two stacked style layers (`/* simplified layout */` overrides the originals), leftover styles from parked features, and inline `onclick`/`style` |
| **Total** | **8/20** | **Poor: needs a structured pass, not just polish** |

## Findings by priority

**P1: navigation doesn't lead with Dividends.** All six links have equal weight in a black slab header. On a phone the nav wraps into a six-row column next to the logo and pushes content below the first screen. Sources, Method and Track record compete with the main task.

**P1: the dividend numbers aren't the hero.** Each card leads with a 0–100 score in 34 px monospace. Yield, payout ratio, years paid and growth sit in a grey `dl` beneath unlabeled bars. The ranking table shows only Yield and Years paid, so payout and growth aren't visible without opening each stock.

**P1: payment history is unreadable.** KO's page has a 103-row table of identical-looking rows. Amounts are rounded to cents ($1.9905 shows as $1.99), the pay date the API returns isn't shown, and there's no year-by-year view of how the dividend has grown.

**P1: horizontal overflow at 375 px.** The ticker page's data-sources table and Method's fixed `220px 1fr 70px` weight grid overflow the page. Summary tables clip a column with no scroll hint.

**P1: accessibility basics.**
- No `:focus-visible` style anywhere.
- No skip link and no `aria-current` on the nav.
- Focus isn't managed when the route changes.
- Range inputs have no label, and the five "Remove" buttons read identically.
- The toast isn't announced to screen readers.
- The bars are color-only. Muted text (#8a867c on #f6f4ef) fails 4.5:1.

**P1: loading and error states are missing.** "Loading…" appears only on first paint. Later navigations leave the old page in place until fetch resolves. A failed fetch or a failed Refresh fails without any message (unhandled promise). The unknown-ticker page shows only the raw API message.

**P2: inconsistent number and date formats.**
- Raw ISO dates appear in What changed, the refresh log and Sources ("2026-12-12 02:11").
- Payout uses 0 decimals in one place and is missing in another.
- Monospace numbers are mixed with sans numbers in the same row.
- Some numeric columns are left-aligned (dividend amount).
- Factor keys appear as `fcf` and `consistency` on Method.

**P2: decorative and loud surfaces.** Hazard-striped demo banner, accent side-stripe on every explainer box, uppercase eyebrow above every heading ("INCOME", "MONITORING"), an outlined plus glowing top card, and 10.5 px all-caps chips.

**P2: no dark mode.** The palette is warm and works well in light mode. A dark mode can reuse the same hues.

**P3: copy.** The explainer box repeats the page subtitle ("What this shows" and the `q` line say the same thing on Dividends).

## What works and should stay

- The warm paper palette and serif headings give it a calm, bookish character that suits income investing.
- The plain-English glossary, the yield attribution ("up from 1.9%: dividend raised") and the exclusion reasons are good product thinking.
- The demo/live distinction and data provenance (retained, stale, estimated dates) are shown honestly.

## Direction for the pass

Keep the incumbent identity (warm paper, amber accent, serif display) but make it quieter:

- A light header with Dividends first and the reference pages (Track record, Sources, Method) visually secondary.
- Dividend metrics as the primary numbers on every card and in the table, with units.
- Sans with tabular numerals for all figures, right-aligned in tables. Monospace is dropped.
- One card style, one chip style, one button pair, and focus rings that come from the palette.
- Every view gets the same loading, empty and error components.
- Tokens for light and dark.

## What the pass changed

- **Navigation.** The header is now light. Dividends, What changed and Watchlist come first. Track record, Sources and Method sit in a smaller, muted reference group after a divider. The current page is marked with `aria-current`, and ticker pages highlight Dividends. Refresh and search stay in the header. On phones the header becomes brand and Refresh, then the nav, then a full-width search.
- **Dividend numbers lead.**
  - Each top-pick card shows Yield (with what drove its change), payout of profit (and of free cash flow), years paid (cuts in red) and 5-year dividend growth.
  - The score drops to a small "Score 94 / 100" tag, and the factor bars move into a "Score breakdown" disclosure with visible points.
  - The ranking table adds Payout and 5-year growth columns. Numeric columns are right-aligned with tabular figures and a real minus sign.
- **Ticker page.**
  - A key-figures strip: yield, annual dividend per share, payout, years paid, growth.
  - A year-by-year bar chart of regular dividends per share. The current year is marked "to date"; years that contain estimated or filing-dated rows are hatched; years with a recorded cut are red.
  - The payment table shows ex-date, pay date, amount to 4 decimals, type and date basis. It opens at the newest 8 payments with "Show all".
  - A score breakdown with points, coverage details, and data sources with formatted dates.
- **States.**
  - A skeleton appears after 150 ms on every route.
  - A single error component with "Try again" catches API failures (including server down).
  - Empty states cover changes, picks, the watchlist, sources, payment history and input metadata.
  - Unknown tickers offer "Add to watchlist".
  - Refresh, watchlist and weight actions handle failures through the toast.
- **Accessibility.**
  - Skip link, a visible focus ring from the palette, and focus moved to the new page's `h1` with a polite announcement on navigation.
  - `th scope`, captions and focusable labelled scroll regions on tables.
  - Labelled sliders and number inputs, and "Remove KO from watchlist" button names.
  - Screen-reader text for factor points, a toast live region, and confirmation before resetting the watchlist.
  - Muted text is now #67635a (about 5.4:1 on the page background).
- **Theme.** One token set with a full dark mode (`prefers-color-scheme`, overridable with `data-theme`). Hard-coded colors were removed from components.
- **Kept on purpose.** The warm paper background and amber accent are the product's existing identity. The detector flags cream backgrounds as a generic default, but replacing them would be a redesign, not this refinement. The font is now the platform UI sans, since no web font was ever loaded.
