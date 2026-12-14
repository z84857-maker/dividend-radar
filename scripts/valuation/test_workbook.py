"""Run with python3 -m unittest discover scripts/valuation. No network required."""
import unittest
from openpyxl import Workbook
from workbook import audit, benchmark


class AuditTest(unittest.TestCase):
    def test_faults_and_controls(self):
        # Synthetic audit fixture. No live financial data.
        book = Workbook()
        book.create_sheet("Sources").append(["FY", 321, "2025-12-31"])
        book["Sources"].append(["Shares", 18, "2026-02-10"])
        book["Sources"].append(["Shares", 16, "2025-11-18"])
        book.create_sheet("DCF").append(["=D11+D12-D13+D10", "=C11+C12-C13-C10", "=Sources!B3", "=#REF!", "=Sources!B1*1000"])
        rules = {
            "DCF!A1": ("working capital", "=D11+D12-D13-D10"),
            "DCF!B1": ("working capital", "=C11+C12-C13-C10"),
            "DCF!C1": ("shares", "=Sources!B2"),
            "DCF!D1": ("reference", "=Sources!B1"),
            "DCF!E1": ("scale", "=Sources!B1")
        }
        issues = audit(book, rules)
        self.assertEqual({i["cell"] for i in issues}, {"DCF!A1", "DCF!C1", "DCF!D1", "DCF!E1"})
        self.assertTrue(all(i["impact"] and i["fix"] and i["observed"] != i["expected"] for i in issues))
        self.assertEqual(benchmark(rules, {"DCF!A1", "DCF!C1", "DCF!B1"}, issues),
                         dict(tp=2, fp=2, fn=1, tn=0, precision=.5, recall=2/3))

    def test_clean_workbook_is_not_a_perfect_recall_claim(self):
        self.assertIsNone(benchmark(["A1"], set(), [])["recall"])

    def test_workbook_audit_survives_serialization(self):
        import json
        import os
        import tempfile
        from pathlib import Path
        from openpyxl import load_workbook
        from workbook import export
        if "MODEL_JSON" not in os.environ:
            self.skipTest("Pass MODEL_JSON from src/valuation.js to exercise the live snapshot")
        model = json.loads(Path(os.environ["MODEL_JSON"]).read_text())
        with tempfile.TemporaryDirectory() as root:
            report = export(model, Path(root))
            self.assertEqual(report["original"], [])
            self.assertEqual(report["benchmark"]["tp"], 4)
            self.assertGreaterEqual(report["benchmark"]["tn"], 6)
            self.assertEqual(report["benchmark"]["fp"], 0)
            self.assertEqual(report["benchmark"]["fn"], 0)
            clean = load_workbook(Path(root) / "LMT.xlsx")
            dirty = load_workbook(Path(root) / "LMT_TEST.xlsx")
            self.assertEqual(len(clean.sheetnames), 9)
            from openpyxl.formula.translate import Translator
            formula = "="+clean["Assumptions"].data_validations.dataValidation[0].formula1
            self.assertEqual(Translator(formula, origin="C10").translate_formula("C11"), formula)
            differences = {f"{ws.title}!{c.coordinate}" for ws in clean if ws.title != "Audit"
                           for row in ws for c in row if c.value != dirty[ws.title][c.coordinate].value}
            self.assertEqual(differences, set(report["injected"]))
            self.assertFalse(any("#REF!" in str(c.value) for row in dirty["Audit"] for c in row))
            self.assertEqual(dirty["Audit"]["E10"].data_type, "f")

    def test_recalculated_workbooks_match_node(self):
        import json
        import os
        from pathlib import Path
        from openpyxl import load_workbook
        if "RECALCULATED_DIR" not in os.environ:
            self.skipTest("Set RECALCULATED_DIR and MODEL_JSON after Excel or LibreOffice recalculation")
        root = Path(os.environ["RECALCULATED_DIR"])
        model = json.loads(Path(os.environ["MODEL_JSON"]).read_text())
        wb = load_workbook(root / "LMT.xlsx", data_only=True)
        dcf = wb["DCF"]
        for c, forecast in zip("BCDEF", model["forecast"]):
            for r, key in [(4,"revenue"), (5,"ebit"), (7,"da"), (8,"capex"), (9,"owc"), (10,"deltaOwc"), (11,"ufcf"), (12,"pv")]:
                self.assertAlmostEqual(dcf[c+str(r)].value, forecast[key], places=6)
        for addr, key in [("B13","terminalValue"), ("B14","pvTerminal"), ("B15","enterpriseValue"), ("B19","equityValue"),
                          ("B21","valuePerShare"), ("B23","upside"), ("B24","terminalShare")]:
            self.assertAlmostEqual(dcf[addr].value, model[key], places=6)
        self.assertAlmostEqual(wb["Reverse DCF"]["A42"].value, model["reverse"]["growth"], places=7)
        self.assertLess(abs(wb["Reverse DCF"]["B42"].value - model["price"]), .01)
        for i, q in enumerate(model["earningsQuality"], 4):
            for c, key in zip("BCDEFGHIJ", ["netIncome","ocf","receivables","inventory","payables","contractAssets","contractLiabilities","netIncomeChange","ocfChange"]):
                self.assertEqual(wb["Earnings Quality"][c+str(i)].value, q[key])
        test = load_workbook(root / "LMT_TEST.xlsx", data_only=True)
        self.assertEqual([c.value for c in test["Audit"][10]], [4,0,0,8,1,1])
        self.assertEqual(test["Peers"]["E4"].value, "Unavailable")
        for book in [wb, test]:
            self.assertEqual([c.coordinate for s in book for row in s for c in row if c.data_type == "e"], [])

    def test_acquisition_cutoff_and_formula_bridge(self):
        from workbook import acquisitions
        # Synthetic target with fictional inputs. Never enters a live export.
        x = dict(ticker="TEST", price=dict(value=5, date="2025-12-01", url="https://example.com"),
                 inputs={k:dict(value=n, period="2025-09-30", filed="2025-11-01", url="https://example.com")
                         for k,n in zip(["revenueTtm","revenuePriorTtm","ebitTtm","daTtm","cash","debt","shares"],[100,90,10,5,20,40,10])},
                 walkAway={"full":{}, "half":{}})
        m = dict(asOf="2025-12-01", acquisition=dict(asOf="2025-12-01", priceDate="2025-12-01", targets=[x],
                 assumptions=dict(savingsRate=.02,taxRate=.21,discountRate=.09,years=5,integrationRate=.02,retainedRate=.25)))
        b = Workbook()
        acquisitions(b, m)
        self.assertEqual(b["Acquisitions"]["B30"].data_type,"f")
        x["inputs"]["debt"]["filed"] = "2025-12-02"
        with self.assertRaises(ValueError):
            acquisitions(Workbook(), m)
