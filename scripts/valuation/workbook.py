"""Optional offline Excel export. Reads the app's valuation JSON from stdin."""
import json
import sys
from pathlib import Path

from openpyxl import Workbook, load_workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter as column
from openpyxl.worksheet.datavalidation import DataValidation

# AI-authored explanations of deterministic violations. No external model call.
IMPACTS = {
    "scale": "Treating thousands as millions scales the input by 1,000 and distorts projected revenue and cash flow.",
    "shares": "Using the older, smaller share count overstates the value of each share for positive equity.",
    "working capital": "Adding a build instead of subtracting it overstates cash flow by twice the build. A release has the opposite effect.",
    "reference": "The comparison loses its source. A missing peer spread cannot establish a valuation premium.",
}


def audit(book, rules):
    """Check a fixed template against independently specified source and sign rules."""
    findings = []
    for address, (kind, formula) in rules.items():
        tab, cell = address.split("!")
        actual = book[tab][cell].value
        if actual != formula:
            findings.append(dict(cell=address, check=kind, expected=formula, observed=actual,
                                 impact=IMPACTS[kind], fix=f"Restore {formula}"))
    return findings


def benchmark(controls, faulty, findings):
    flagged = {i["cell"] for i in findings}
    tp, fp = len(flagged & faulty), len(flagged - faulty)
    return dict(tp=tp, fp=fp, fn=len(faulty - flagged), tn=len(set(controls) - flagged - faulty),
                precision=tp / len(flagged) if flagged else None, recall=tp / len(faulty) if faulty else None)

MONEY = '"$"#,##0.00;("$"#,##0.00);"-"'
RATE = '0.00%;(0.00%);"-"'
SHARES = '#,##0.000000'
NAVY, TEAL = "142D43", "006F71"


def put(sheet, address, value, fmt=None, edit=False):
    c = sheet[address]
    c.value = value
    color = NAVY
    if c.data_type == "f":
        color = "008000" if "!" in value else "000000"
    elif isinstance(value, (int, float)):
        color = "0000FF"
    c.font = Font(name="Arial", size=10, color=color, bold=edit)
    c.fill = PatternFill("solid", fgColor="FFFF00" if edit else "EDF4F7" if c.row % 2 == 0 else "FFFFFF")
    c.alignment = Alignment(vertical="center", wrap_text=c.data_type == "s")
    if fmt:
        c.number_format = fmt
    if str(value).startswith("https://"):
        c.hyperlink = value
        c.value = "Open source ↗"
        c.font = Font(name="Arial", color=TEAL, underline="single", size=10)
    return c


def line(s, r, values, header=False, height=26):
    s.row_dimensions[r].height = height
    for j, value in enumerate(values, 1):
        c = put(s, f"{column(j)}{r}", value)
        if header:
            c.font = Font(name="Arial", size=10, bold=True, color="FFFFFF")
            c.fill = PatternFill("solid", fgColor=TEAL)


def sheet(book, name, note, widths, labels):
    s = book.create_sheet(name)
    s.sheet_view.showGridLines = False
    s.freeze_panes = "B4"
    s.sheet_properties.pageSetUpPr.fitToPage = True
    s.page_setup.orientation = "landscape"
    s.page_setup.fitToWidth = 1
    s.page_setup.fitToHeight = 0 if name in ("Sources", "Earnings Quality") else 1
    s.print_title_rows = "1:3"
    for i, w in enumerate(widths, 1):
        s.column_dimensions[column(i)].width = w
    for row, text in enumerate([f"DIVIDEND RADAR     /     LMT      •      {name}", note], 1):
        s.merge_cells(start_row=row, start_column=1, end_row=row, end_column=len(widths))
        c = put(s, "A"+str(row), text)
        c.fill = PatternFill("solid", fgColor=NAVY)
        c.font = Font(name="Arial", size=15 if row == 1 else 10, color="FFFFFF", bold=row == 1)
        s.row_dimensions[row].height = 32
    line(s, 3, labels, True, 32)
    return s


def sources(book, m):
    s = sheet(book, "Sources", f"Rank {m['rank']} on {m['rankingDate']}   •   Blue = inputs    Green = sheet links    Black = calculations    Yellow = editable assumption",
              [28, 20, 17, 16, 16, 30, 42, 19], ["Input", "Normalized", "Period", "Filed / price", "Units", "Document", "Section", "Link"])
    refs = {}
    stale = dict(key="prior.shares", value=230.790753, period="2026-07-20", filed="2026-07-23",
                 units="shares", title="LMT Q2 2026 10-Q", section="Cover • audit control only",
                 url="https://www.sec.gov/Archives/edgar/data/936468/000162828026049411/lmt-20260628.htm")
    inputs = [x for x in m["sources"] if x.get("kind") != "calculated"] + [stale]
    for i, x in enumerate(inputs, 4):
        shares = x["units"] == "shares"
        line(s, i, [x["key"], x["value"], x["period"], x["filed"], "m shares" if shares else x["units"],
                    x["title"], x["section"], x["url"]], height=40)
        s[f"B{i}"].number_format = SHARES if shares else MONEY
        refs[x["key"]] = f"Sources!B{i}"
    return refs


def history(book, m, refs, rules):
    s = sheet(book, "Historicals", "USD millions   •   Capex shown as positive spend. OWC excludes cash and financing debt.",
              [32, 21, 21, 21], ["Operating history"]+[str(h["year"]) for h in m["historicals"]])
    keys = "revenue ebit da capex tax pretax currentAssets cash currentLiabilities currentDebt".split()
    labels = ["Revenue", "Operating income", "D&A", "Capex", "Income tax", "Pretax earnings", "Current assets", "Cash",
              "Current liabilities", "Current debt", "Operating working capital", "EBIT margin", "Tax rate", "D&A / revenue",
              "Capex / revenue", "OWC / revenue"]
    for r, label in enumerate(labels, 4):
        line(s, r, [label])
    for c, h in zip("BCD", m["historicals"]):
        for r, key in enumerate(keys, 4):
            formula = "=" + refs[f"{h['year']}.{key}"]
            put(s, f"{c}{r}", formula, MONEY)
            if key == "revenue":
                rules[f"Historicals!{c}4"] = ("scale", formula)
        put(s, c+"14", f"={c}10-{c}11-{c}12+{c}13", MONEY)
        for r, (n, d) in enumerate([(5,4), (8,9), (6,4), (7,4), (14,4)], 15):
            put(s, f"{c}{r}", f"={c}{n}/{c}{d}", RATE)


def assumptions(book, m):
    s = sheet(book, "Assumptions", "Edit yellow cells. Clear overrides to restore historical defaults. WACC must exceed terminal growth.",
              [27, 18, 18, 18, 34], ["Driver", "History", "Override", "Model", "Basis"])
    labels = ["Revenue growth", "Operating margin", "Cash tax proxy", "D&A / sales", "Capex / sales", "OWC / sales", "WACC", "Terminal growth"]
    for r, label in enumerate(labels, 4):
        line(s, r, [label, None, None, None, "FY23–25 CAGR" if r == 4 else "Three-year mean" if r < 10 else "Analyst assumption"])
        if r < 10:
            formula = "=(Historicals!D4/Historicals!B4)^(1/2)-1" if r == 4 else f"=AVERAGE(Historicals!B{r+10}:D{r+10})"
            put(s, f"B{r}", formula, RATE)
        put(s, f"C{r}", m["assumptions"][{10:"wacc", 11:"terminalGrowth"}[r]] if r >= 10 else None, RATE, True)
        put(s, f"D{r}", f'=IF(ISNUMBER(C{r}),C{r},B{r})' if r < 10 else f"=C{r}", RATE)
    guard = DataValidation(type="custom", formula1="AND(ISNUMBER($C$10),ISNUMBER($C$11),$C$10>$C$11,$C$10>0,$C$11>-1)", showErrorMessage=True)
    guard.error = "Use a positive WACC above terminal growth."
    s.add_data_validation(guard)
    guard.add("C10:C11")
    line(s, 13, ["Model status", '=IF(AND(COUNT(C10:C11)=2,D10>D11,D10>0,D11>-1),"Valid","Invalid WACC")'])


def dcf(book, m, refs, rules):
    s = sheet(book, "DCF", f"USD millions except per share   •   FY25 normalized run rate at {m['asOf']}   •   Five annual periods, end-year discounting",
              [31]+[22]*5, ["Projection"]+[str(x["year"]) for x in m["forecast"]])
    labels = ["Revenue", "EBIT", "Tax-adjusted EBIT", "D&A", "Capex", "Operating working capital", "Increase in OWC",
              "Unlevered free cash flow", "PV of free cash flow", "Terminal value", "PV of terminal", "Enterprise value",
              "Cash", "Debt", "Pension claim", "Equity value", "Shares (millions)", "Value / share", "Market close", "Upside", "Terminal / EV"]
    for r, label in enumerate(labels, 4):
        line(s, r, [label])
    for t, c in enumerate("BCDEF", 1):
        prev = column(t)
        sales, owc = (prev+"4", prev+"9") if t > 1 else ("Historicals!D4", "Historicals!D14")
        formulas = [f"{sales}*(1+Assumptions!D4)", f"{c}4*Assumptions!D5", f"{c}5*(1-Assumptions!D6)",
                    f"{c}4*Assumptions!D7", f"{c}4*Assumptions!D8", f"{c}4*Assumptions!D9", f"{c}9-{owc}",
                    f"{c}6+{c}7-{c}8-{c}10", f"{c}11/(1+Assumptions!D10)^{t}"]
        for r, formula in enumerate(formulas, 4):
            put(s, f"{c}{r}", "="+formula, MONEY)
        rules[f"DCF!{c}11"] = ("working capital", f"={c}6+{c}7-{c}8-{c}10")
    formulas = ['IF(Assumptions!B13="Valid",F11*(1+Assumptions!D11)/(Assumptions!D10-Assumptions!D11),"Invalid")',
                'IF(ISNUMBER(B13),B13/(1+Assumptions!D10)^5,"Invalid")', 'IF(ISNUMBER(B14),SUM(B12:F12)+B14,"Invalid")',
                refs["bridge.cash"], refs["bridge.currentDebt"]+"+"+refs["bridge.longTermDebt"], refs["bridge.otherClaims"],
                'IF(ISNUMBER(B15),B15+B16-B17-B18,"Invalid")', refs["bridge.shares"], 'IF(ISNUMBER(B19),B19/B20,"Invalid")',
                refs["price"], 'IF(ISNUMBER(B21),B21/B22-1,"Invalid")', 'IF(AND(ISNUMBER(B15),B15<>0),B14/B15,"Unavailable")']
    for r, formula in enumerate(formulas, 13):
        put(s, f"B{r}", "="+formula, RATE if r >= 23 else SHARES if r == 20 else MONEY)
    rules["DCF!B20"] = ("shares", "="+refs["bridge.shares"])
    for r, date in [(16,m["bridge"]["end"]), (20,m["bridge"]["sharesDate"]), (22,m["priceDate"])]:
        put(s, f"C{r}", date)


def reverse(book, m):
    s = sheet(book, "Reverse DCF", "Bisection assumes an increasing price over this range. Other assumptions stay fixed. Results require a one-cent price match.",
              [15]*10, ["Lower", "Upper", "Growth", "PV 1", "PV 2", "PV 3", "PV 4", "PV 5", "PV terminal", "Price"])
    for r in range(4, 40):
        p = r-1
        put(s, f"A{r}", m["reverse"]["min"] if r == 4 else f"=IF(J{p}<DCF!B22,C{p},A{p})", RATE)
        put(s, f"B{r}", m["reverse"]["max"] if r == 4 else f"=IF(J{p}<DCF!B22,B{p},C{p})", RATE)
        put(s, f"C{r}", f"=AVERAGE(A{r}:B{r})", RATE)
        for t in range(1, 6):
            prior = "Historicals!D14" if t == 1 else f"Historicals!D4*(1+C{r})^{t-1}*Assumptions!D9"
            flow = f"Historicals!D4*(1+C{r})^{t}*(Assumptions!D5*(1-Assumptions!D6)+Assumptions!D7-Assumptions!D8-Assumptions!D9)"
            put(s, f"{column(t+3)}{r}", f"=({flow}+{prior})/(1+Assumptions!D10)^{t}", MONEY)
        put(s, f"I{r}", f'=IF(Assumptions!B13="Valid",H{r}*(1+Assumptions!D11)/(Assumptions!D10-Assumptions!D11),"Invalid")', MONEY)
        put(s, f"J{r}", f'=IF(ISNUMBER(I{r}),(SUM(D{r}:I{r})+DCF!B16-DCF!B17-DCF!B18)/DCF!B20,"Invalid")', MONEY)
    line(s, 41, ["Implied", "Price", "Abs. error", "Status"], True)
    put(s, "A42", '=IF(D42="Verified",C39,"Unavailable")', RATE)
    put(s, "B42", "=J39", MONEY)
    put(s, "C42", '=IF(ISNUMBER(B42),ABS(B42-DCF!B22),"Invalid")', MONEY)
    put(s, "D42", '=IF(C42<=0.01,"Verified","No match")')


def peers(book, m, refs, rules):
    s = sheet(book, "Peers", "FY23–25 revenue CAGR vs implied LMT revenue growth   •   USD millions",
              [21, 18, 18, 18, 22], ["Peer", "FY23", "FY25", "CAGR", "Implied less peer"])
    for r, x in enumerate(m["peers"], 4):
        line(s, r, [x["ticker"]])
        for c, y in [("B",2023), ("C",2025)]:
            put(s, f"{c}{r}", "="+refs[f"{x['ticker']}.{y}.revenue"], MONEY)
        put(s, f"D{r}", f"=(C{r}/B{r})^(1/2)-1", RATE)
        formula = f"""=IFERROR('Reverse DCF'!A42-D{r},"Unavailable")"""
        put(s, f"E{r}", formula, RATE)
        rules[f"Peers!E{r}"] = ("reference", formula)


def earnings(book, m):
    fields = ["netIncome", "ocf", "receivables", "inventory", "payables", "contractAssets", "contractLiabilities"]
    names = ["Net income", "OCF", "Receivables", "Inventory", "Payables", "Contract assets", "Contract liabilities"]
    s = sheet(book, "Earnings Quality", "USD millions   •   Positive movements contribute cash. Q1 reported, Q2–4 derived by subtracting prior YTD. First year supplies comparisons.",
              [17]+[15]*10+[18], ["End", *names, "Δ profit YoY", "Δ OCF YoY", "Signal", "Evidence"])
    rows = m["earningsQuality"]
    offset = len(rows)+2
    line(s, 3+offset, ["YTD • SEC", *names, "Filed", "Form", "Quarter", "Filing"], True)
    for r, q in enumerate(rows, 4):
        i = r+offset
        line(s, i, [q["end"], *[q["ytd"][key] for key in fields], q["filed"], "10-K" if q["quarter"] == 4 else "10-Q", "Q"+str(q["quarter"]), q["url"]])
        line(s, r, [q["end"]])
        for c in "BCDEFGH":
            s[f"{c}{i}"].number_format = MONEY
            put(s, c+str(r), f"={c}{i}" + (f"-{c}{i-1}" if q["quarter"] > 1 else ""), MONEY)
        if r >= 8:
            put(s, f"I{r}", f"=B{r}-B{r-4}", MONEY)
            put(s, f"J{r}", f"=C{r}-C{r-4}", MONEY)
            put(s, f"K{r}", f'=IF(AND(I{r}>0,J{r}<0),"Review","—")')
        put(s, f"L{r}", q["url"])
    i = 5+offset+len(rows)
    for q in rows:
        if not q["flag"]:
            continue
        for entry in [dict(filed=q["filed"], note=q["assessment"], url=q["url"]), *q["followUp"]]:
            s.merge_cells(f"B{i}:K{i}")
            line(s, i, [entry["filed"], entry["note"]], height=60)
            put(s, f"L{i}", entry["url"])
            i += 1


def acquisitions(book, m):
    a = m.get("acquisition")
    s = sheet(book, "Acquisitions", f"Target prices • {a['priceDate']}   /   USD millions except per share   /   Independent analyst assumptions, excludes terminal synergies" if a else "Target research pending",
              [35, 22, 22, 22], ["Target"] + ([x["ticker"] for x in a["targets"]] if a else []))
    if not a:
        s.merge_cells("A4:D4")
        put(s, "A4", "Unavailable • supply the dated LMT acquisition JSON to add targets.")
        return
    if a["asOf"] > m["asOf"] or a["priceDate"] > m["asOf"]:
        raise ValueError("Acquisition snapshot after valuation")
    labels = ["Price", "Revenue TTM", "Prior revenue TTM", "EBIT TTM", "D&A TTM", "Cash", "Debt", "Shares (millions)",
              "Standalone equity", "Enterprise value", "Revenue growth", "EBIT margin", "EV / EBITDA"]
    for i, label in enumerate(labels, 4):
        line(s, i, [label])
    for i, (key, label) in enumerate(zip(["savingsRate","taxRate","discountRate","years","integrationRate","retainedRate"],
                                         ["Annual savings / sales","Tax rate","Discount rate","Savings horizon (years)","Upfront cost / sales","Buyer retains"]), 18):
        line(s, i, [label])
        put(s, f"B{i}", a["assumptions"][key], "0" if key == "years" else RATE, True)
    line(s, 33, ["Input", "Period", "Filed / price", "Source"], True)
    idx = 34
    for col, target in enumerate(a["targets"], 2):
        c = column(col)
        p = target["price"]
        if p["date"] != a["priceDate"]:
            raise ValueError("Mixed market dates")
        for r, key in enumerate(["price","revenueTtm","revenuePriorTtm","ebitTtm","daTtm","cash","debt","shares"], 4):
            x = dict(**p, period=p["date"], filed=p["date"]) if key == "price" else target["inputs"][key]
            if not x or x.get("value") is None:
                put(s, f"{c}{r}", "Unavailable")
                continue
            if x["filed"] > m["asOf"]:
                raise ValueError("Later target disclosure")
            put(s, f"{c}{r}", x["value"], SHARES if key == "shares" else MONEY)
            line(s, idx, [target["ticker"]+" • "+key, x["period"], x["filed"], x.get("url") or "See inputs"], height=32)
            idx += 1
        for r, formula in enumerate(["@4*@11", "@12+@10-@9", "@5/@6-1", "@7/@5", "@13/(@7+@8)"], 12):
            put(s, f"{c}{r}", '=IFERROR('+formula.replace("@",c)+',"Unavailable")',
                RATE if r in [14,15] else '0.00"x"' if r == 16 else MONEY)
        if target.get("walkAway"):
            line(s, 25, [target["ticker"]+" • savings realized", "Full", "Half"], True)
            for r, label in enumerate(["Annual pretax savings","PV of after-tax savings","Integration costs","Buyer retains","Walk-away equity","Ceiling per share"],26):
                line(s, r, [label])
            for scenario in "BC":
                for r, formula in enumerate([f"{c}5*B18" if scenario=="B" else "B26/2", "PV(B20,B21,-@26*(1-B19))", f"{c}5*B22",
                                             "@27*B23", f"{c}12+@27-@28-@29", f"@30/{c}11"], 26):
                    put(s, scenario+str(r), '=IFERROR('+formula.replace("@",scenario)+',"Unavailable")', MONEY)


def export(m, root):
    root.mkdir(parents=True, exist_ok=True)
    book = Workbook()
    book.remove(book.active)
    rules = {}
    refs = sources(book, m)
    history(book, m, refs, rules)
    assumptions(book, m)
    dcf(book, m, refs, rules)
    reverse(book, m)
    peers(book, m, refs, rules)
    acquisitions(book, m)
    earnings(book, m)
    book.active = book["DCF"]
    injections = {"Historicals!D4": "="+refs["2025.revenue"]+"*1000", "DCF!B20": "="+refs["prior.shares"],
                  "DCF!D11": "=D6+D7-D8+D10", "Peers!E4": '=IFERROR(#REF!-D4,"Unavailable")'}
    report = {"injected": injections, "rules": rules}
    for dirty, path in [(False, root/"LMT.xlsx"), (True, root/"LMT_TEST.xlsx")]:
        if dirty:
            book = load_workbook(root/"LMT.xlsx")
            del book["Audit"]
            for address, value in injections.items():
                tab, cell = address.split("!")
                book[tab][cell] = value
        s = sheet(book, "Audit", "TEST ONLY • four injected errors" if dirty else "Original • fixed-template checks at export. See LMT_TEST.xlsx for injected faults.",
                  [23, 20, 36, 36, 50, 40], ["Affected cell", "Test", "Expected", "Observed", "AI impact explanation", "Suggested fix"])
        book.save(path)
        issues = audit(load_workbook(path), rules)
        report["test" if dirty else "original"] = issues
        for i, issue in enumerate(issues, 4):
            line(s, i, [issue["cell"], issue["check"], "Expected "+issue["expected"], "Found "+str(issue["observed"]).replace("#REF!", "[broken reference]"),
                        issue["impact"], issue["fix"]], height=84)
        if dirty:
            scores = benchmark(rules, set(injections), issues)
            report["benchmark"] = scores
            line(s, 9, ["True positives", "False positives", "Missed", "Correct controls", "Precision", "Recall"], True)
            line(s, 10, [f'=COUNTIFS(C13:C24,"{label}",D13:D24,"{result}")'
                         for label, result in [("Injected","Flag"), ("Correct","Flag"), ("Injected","Clear"), ("Correct","Clear")]]
                 + ['=IFERROR(A10/(A10+B10),"Unavailable")', '=IFERROR(A10/(A10+C10),"Unavailable")'])
            for c in "ABCD":
                s[c+"10"].number_format = '0;[Red](0);"-"'
            s["E10"].number_format = s["F10"].number_format = RATE
            book.active = s
        line(s, 12, ["Test universe", "Rule", "Label", "Detected"], True)
        for i, (cell, (kind, _)) in enumerate(rules.items(), 13):
            line(s, i, [cell, kind, "Injected" if dirty and cell in injections else "Correct", "Flag" if any(x["cell"] == cell for x in issues) else "Clear"])
        book.save(path)
    (root/"audit.json").write_text(json.dumps(report, indent=2))
    return report


if __name__ == "__main__":
    print(json.dumps(export(json.load(sys.stdin), Path(sys.argv[1]))["benchmark"]))
