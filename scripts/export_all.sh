#!/bin/bash
# Regenerate every valuation export from the running app (default) or a saved analysis JSON.
#   scripts/export_all.sh            # uses http://localhost:3000/api/valuation/<TICKER>
#   TICKER=LMT SRC=analysis.json scripts/export_all.sh
set -e
cd "$(dirname "$0")/.."
TICKER=${TICKER:-LMT}; PORT=${PORT:-3000}; OUT=${OUT:-exports}
if [ -z "$SRC" ]; then SRC="$OUT/${TICKER}_analysis.json"; mkdir -p "$OUT"; curl -sf "http://localhost:$PORT/api/valuation/$TICKER" -o "$SRC"; fi
python3 scripts/export_workbook.py --file "$SRC" --out "$OUT"
python3 scripts/audit_workbook.py benchmark "$OUT/${TICKER}_valuation_model.xlsx"
node scripts/export_pitch.cjs --file "$SRC" --out "$OUT"
