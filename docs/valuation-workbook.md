# LMT valuation workbook

Run `node scripts/valuation-workbook.js` from the repository root. The optional exporter needs Python 3 with openpyxl 3.1 (set `PYTHON` to its executable). The app itself remains dependency-free. No network or provider requests are needed. If the acquisition module is missing, that sheet shows a coverage gap. A dated acquisition JSON file may also be passed as the first argument.

The exporter writes **LMT.xlsx**, **LMT_TEST.xlsx** and **audit.json** to `data/valuation-exports/`. Open in Excel or LibreOffice to calculate. Change yellow cells on Assumptions. Clear C4:C9 for historical defaults. WACC and terminal growth start at 9% and 2.5% as analyst assumptions. The reverse worksheet bisects the full interval assuming an increasing price and only accepts a match within one cent. For unusual non-monotone cases use the app's finer bracket search.

The disposable test copy introduces four faults. FY25 revenue is multiplied by 1,000, the denominator uses the July share count instead of October, the year-three OWC adjustment is reversed and one peer comparison contains a broken reference behind an error handler. The original remains untouched. Audit compares re-opened formulas to required relationships at export, independent of the fault labels. The Audit tab documents the fixed test population, detections, AI-authored impact notes and repairs. Its counts measure these 12 template cells only. Equivalent formula rewrites may be flagged. This does not validate untested cells, underlying filings or subsequent user edits.

For independent comparison, save the model and recalculate both workbooks in Excel or LibreOffice, preserving XLSX format. Run the following using the same Python environment.

```sh
export RECALCULATED_DIR=data/valuation-exports
export MODEL_JSON="$RECALCULATED_DIR/model.json"
node --input-type=module -e "import {valuation} from './src/valuation.js'; console.log(JSON.stringify(valuation()))" > "$MODEL_JSON"
python3 -m unittest discover scripts/valuation
```
