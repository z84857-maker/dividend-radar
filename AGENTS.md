# Dividend Radar development

Keep the active app focused on dividend screening, payment history, coverage and tracking. Treat `parked/` as an archive. Never import or serve it.

- Codex owns backend, data providers, financial logic and tests.
- Claude Code owns frontend, UI and accessibility in `public/`.
- Each agent works on its own branch. Coordinate API changes across roles and review diffs before committing.
- Use Node.js 20+ and ES modules. No install or build is required. Run `npm start` from the repository root and open http://localhost:3000. Run `npm test` before handing off changes.
- For isolated smoke checks run `DATA_MODE=demo DATA_DIR="$(mktemp -d)" SCHEDULER=off ANTHROPIC_API_KEY='' npm start`. Check the default ranking, a ticker and relevant empty/error states. Verify keyboard navigation, visible focus and readable layout on narrow screens.
- Never fabricate financial data or test results. Mark synthetic fixtures explicitly and keep them separate from live records. Preserve input dates, provenance, split basis and unavailable states. Add regression tests for changed financial rules.
- Never print or commit secrets, including `.env` and `config/settings.env`. Keep runtime data and generated exports out of source changes.
