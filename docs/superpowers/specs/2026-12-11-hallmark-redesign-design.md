# Hallmark redesign of the dividend UI (short design)

Approved by the coordinator on 2026-12-11 (option A).

**Intent.** The owner wants the app to look professional, distinctive and clearly about dividends. Earlier passes fixed overflow and a covered heading but kept a generic warm-paper look.

**Goals.** One visual system that reads as a dividend ledger. Dividend figures lead every screen. Light and dark themes, AA contrast, visible focus, no overflow at 375 px, working loading, empty and error states.

**Non-goals.** No change to financial calculations, scoring, providers, API shapes, routes, ids, handlers or `data-*` hooks. Every number is shown exactly as the API returns it.

**Anti-goals.** Marketing-site tropes (hero photos, eyebrows, tracked caps, gradients), colour as the only signal for a cut or warning, a third-party font request.

**Constraints.** Keep the content-hashed asset URLs, wrapping flag chips (`.flags .chip`) and the one-line sticky-header media query that the tests pin.

**Approaches.**
- A (picked): Hallmark's Ink theme as an app screen. White paper, hueless ink, Epilogue 700 over 400 self-hosted with its OFL licence, hairline ledger rules, one teal that means "qualifies / paid", one muted red waived for cuts and missing data, always paired with text.
- B: polish the incumbent warm-paper serif look. Rejected: the owner already called it generic.
- C: Hallmark's Dusk theme. Rejected: photo-led marketing material, weaker for dense tables.

**Decided.** Self-hosted Epilogue in `public/fonts`, copied by the static site builder. Tabular figures on all numbers. Dark mode with the same teal and red, both AA.

**Left to the builder.** Exact spacing scale, per-page composition inside the existing shell, the year-by-year chart styling.
