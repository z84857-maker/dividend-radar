#!/usr/bin/env python3
"""Export the Dividend Radar valuation workspace to a formula-driven Excel model.

Usage:
  python3 scripts/export_workbook.py --url http://localhost:3000/api/valuation/LMT --out exports
  python3 scripts/export_workbook.py --file analysis.json --out exports

Sheets: Sources, Historical, Assumptions, DCF, Reverse DCF, Peers, Acquisitions, Earnings Quality, Audit.
Every reported figure is entered once on Sources (with its filing, table and verification) and referenced from there;
every model figure is a formula. Colors: blue = hardcoded input, black = formula, green = link to another sheet,
yellow fill = key assumption you can change.
"""
import argparse, json, os, sys, urllib.request
from datetime import date
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.comments import Comment
from openpyxl.utils import get_column_letter

BLUE, GREEN, BLACK = Font(name='Arial', size=10, color='0000FF'), Font(name='Arial', size=10, color='008000'), Font(name='Arial', size=10, color='000000')
BOLD, TITLE, SMALL = Font(name='Arial', size=10, bold=True), Font(name='Arial', size=14, bold=True), Font(name='Arial', size=9, italic=True, color='555555')
HDR = Font(name='Arial', size=10, bold=True, color='FFFFFF')
HFILL, YELLOW, GREY = PatternFill('solid', fgColor='1F2937'), PatternFill('solid', fgColor='FFFF00'), PatternFill('solid', fgColor='F2F2F2')
TOP = Border(top=Side(style='thin', color='000000'))
MM = '#,##0;(#,##0);"-"'
MM1 = '#,##0.0;(#,##0.0);"-"'
USD = '$#,##0.00;($#,##0.00);"-"'
PCT = '0.0%;(0.0%);"-"'
PCT2 = '0.00%;(0.00%);"-"'
MULT = '0.0"x"'
DATE = 'yyyy-mm-dd'

def q(sheet):
    return f"'{sheet}'" if ' ' in sheet else sheet

def put(ws, cell, value, font=BLACK, fmt=None, fill=None, bold=False, comment=None):
    c = ws[cell]
    c.value = value
    c.font = Font(name='Arial', size=10, bold=bold, color=font.color) if bold else font
    if fmt: c.number_format = fmt
    if fill: c.fill = fill
    if comment: c.comment = Comment(comment, 'Dividend Radar')
    return c

def header(ws, row, labels, col=1):
    for i, l in enumerate(labels):
        c = ws.cell(row=row, column=col + i, value=l)
        c.font, c.fill, c.alignment = HDR, HFILL, Alignment(wrap_text=True, vertical='center')

def to_date(s):
    return date.fromisoformat(s[:10]) if s else None

def build(a, out_dir):
    os.makedirs(out_dir, exist_ok=True)
    t = a['subject']['ticker']
    wb = Workbook()
    names = ['Sources', 'Historical', 'Assumptions', 'DCF', 'Reverse DCF', 'Peers', 'Acquisitions', 'Earnings Quality', 'Audit']
    wb.active.title = names[0]
    for n in names[1:]: wb.create_sheet(n)
    S, H, A, D, R, P, Q, E, AU = (wb[n] for n in names)
    for ws in wb.worksheets: ws.sheet_view.showGridLines = False

    # ------------------------------------------------------------------ Sources
    put(S, 'A1', f"{a['subject']['name']} ({t}) — sources for every reported figure", TITLE)
    put(S, 'A2', f"Valuation date {a['asOf']}; prices on {a['priceDate']}. Only filings filed on or before the valuation date are used. Value (USD) is the figure as tagged in the filing; Value ($mm) converts it. Verification: the number was searched in the filing document next to its line label.", SMALL)
    put(S, 'A3', 'Kinds: Reported = from a filing or market data source · Calculated = computed from reported figures · Assumption = analyst choice (see Assumptions).', SMALL)
    cols = ['ID', 'Input', 'Kind', 'XBRL concept', 'Period', 'Period end', 'Period type', 'Value (USD or shares)', 'Value ($mm or m shares)', 'Reported as', 'Document', 'Form', 'Filed', 'Table / section', 'Link', 'Verification', 'Evidence (text next to the number)']
    header(S, 5, cols)
    row = 6
    idx = {}
    def src_row(key, ptype, end, label, kind, concept, value, scale_note, doc, form, filed, section, url, verif, snippet, period_label, units='USD'):
        nonlocal row
        r = row
        put(S, f'A{r}', f'S{r - 5:03d}'); put(S, f'B{r}', label); put(S, f'C{r}', kind); put(S, f'D{r}', concept)
        put(S, f'E{r}', period_label); put(S, f'F{r}', to_date(end), fmt=DATE); put(S, f'G{r}', ptype)
        if value is not None:
            put(S, f'H{r}', value, BLUE, '#,##0' if abs(value) >= 100 else '0.0000')
            put(S, f'I{r}', f'=H{r}/1000000' if units in ('USD', 'shares') else f'=H{r}', BLACK, MM1)
        else:
            put(S, f'H{r}', None); put(S, f'I{r}', 'missing', SMALL)
        put(S, f'J{r}', scale_note); put(S, f'K{r}', doc); put(S, f'L{r}', form); put(S, f'M{r}', to_date(filed), fmt=DATE); put(S, f'N{r}', section)
        if url:
            c = put(S, f'O{r}', 'open filing'); c.hyperlink = url; c.font = Font(name='Arial', size=10, color='0563C1', underline='single')
        put(S, f'P{r}', verif); put(S, f'Q{r}', snippet)
        idx[(key, ptype, end)] = r
        row += 1
        return r

    VTXT = {'verified': 'Verified in filing text', 'number-only': 'Number found; line label not confirmed', 'not-found': 'Not found in document', 'not-checked': 'Not checked', 'document-unavailable': 'Document unavailable'}
    for i in a['sources']:
        if i['status'] != 'ok':
            src_row(i['key'], i['period']['type'], i['period']['end'], i['label'], 'Reported (missing)', ' / '.join([]), None, '', i.get('reason', ''), '', None, '', None, 'Missing — treated as 0 where optional', '', i['period']['label'])
            continue
        v = i.get('verification') or {}
        src_row(i['key'], i['period']['type'], i['period']['end'], i['label'], 'Reported', i['concept'], i['value'],
                f"{v.get('reportedAs', '')} ({v.get('reportedScale', '')})" if v.get('reportedAs') else '', i['source']['title'], i['source']['form'], i['source']['filed'],
                v.get('section') or i.get('statement', ''), i['source'].get('url'), VTXT.get(v.get('status'), v.get('status', '')), v.get('snippet', ''), i['period']['label'], i.get('units', 'USD'))
    for sh in a['shareHistory']:
        if ('sharesOutstanding', 'instant', sh['end']) in idx: continue
        src_row('sharesOutstanding', 'instant', sh['end'], 'Common shares outstanding (cover page)', 'Reported', 'dei:EntityCommonStockSharesOutstanding', sh['value'], '', f"{a['subject']['name']} Form {sh['form']} cover page (filed {sh['filed']})", sh['form'], sh['filed'], 'Cover page', sh['url'], 'Not checked (cover page count, earlier filing)', '', f"as of {sh['end']}", 'shares')
    p = a['subject']['price']
    r_price = src_row('price', 'market', a['priceDate'], f"{t} share price (official close)", 'Reported (market)', 'Closing price', p['close'], '', f"Daily closing price, {p['source']} (fetched {p['fetchedAt'][:16]} UTC)", 'Market data', p['fetchedAt'][:10], 'Daily price history', None, 'Market data — not a filing', '', f"close on {p['date']}", 'price')
    rf = a['riskFree']
    r_rf = src_row('riskFree', 'market', rf['date'], rf['label'], 'Reported (market)', rf['series'], rf['value'], '', rf['source'], 'FRED', rf['date'], 'Daily series', rf['url'], 'Official statistical series', '', f"on {rf['date']}", 'rate')
    S[f'H{r_rf}'].number_format = PCT2; S[f'I{r_rf}'].number_format = PCT2
    S[f'H{r_price}'].number_format = USD; S[f'I{r_price}'].number_format = USD
    for col, w in zip('ABCDEFGHIJKLMNOPQ', [7, 36, 16, 44, 26, 11, 9, 18, 14, 18, 52, 7, 11, 34, 11, 30, 70]):
        S.column_dimensions[col].width = w
    S.freeze_panes = 'C6'
    SR = lambda key, ptype, end: f"Sources!$I${idx[(key, ptype, end)]}" if (key, ptype, end) in idx else None

    # ------------------------------------------------------------------ Historical
    fy = [h['end'] for h in a['history']]
    prior_fy = next((i['period']['end'] for i in a['sources'] if i['key'] == 'assetsCurrent' and i['period']['end'] < fy[0]), None)
    ttm_end = a['ttm']['end']
    ytd = [i for i in a['sources'] if i['period']['type'] == 'YTD' and i['key'] == 'revenue']
    ytd_end = max(i['period']['end'] for i in ytd) if ytd else None
    pytd_end = min(i['period']['end'] for i in ytd) if ytd else None
    put(H, 'A1', f"{a['subject']['name']} — historical financials ($ millions)", TITLE)
    put(H, 'A2', 'Green = link to Sources (reported figure). Black = formula. TTM = latest fiscal year + year-to-date − prior-year year-to-date.', SMALL)
    header(H, 4, ['', 'Line item', f"FY{prior_fy[:4] if prior_fy else ''} (balance only)", *[f'FY{e[:4]}' for e in fy], f'TTM to {ttm_end}'])
    cols_fy = ['D', 'E', 'F']
    flow = [(5, 'revenue', 'Revenue'), (6, 'operatingIncome', 'Operating income'), (7, 'da', 'Depreciation & amortization'), (8, 'capex', 'Capital expenditures'),
            (9, 'pretax', 'Pre-tax income'), (10, 'tax', 'Income tax expense'), (11, 'interestExpense', 'Interest expense')]
    for r, key, label in flow:
        put(H, f'B{r}', label)
        for c, end in zip(cols_fy, fy):
            ref = SR(key, 'FY', end)
            put(H, f'{c}{r}', f'={ref}' if ref else 0, GREEN if ref else BLUE, MM, comment=None if ref else 'Not reported in the filing data — entered as 0')
        a_fy, a_y, a_py = SR(key, 'FY', fy[-1]), SR(key, 'YTD', ytd_end), SR(key, 'YTD', pytd_end)
        if a_fy and a_y and a_py: put(H, f'G{r}', f'={a_fy}+{a_y}-{a_py}', BLACK, MM)
        else: put(H, f'G{r}', f'=F{r}', BLACK, MM, comment='Year-to-date figures not reported separately — fiscal-year value used')
    calc = [(12, 'Operating margin', '={c}6/{c}5', PCT), (13, 'Effective tax rate', '={c}10/{c}9', PCT), (14, 'D&A (% of revenue)', '={c}7/{c}5', PCT2), (15, 'Capital expenditures (% of revenue)', '={c}8/{c}5', PCT2)]
    for r, label, f, fmt in calc:
        put(H, f'B{r}', label)
        for c in cols_fy + ['G']: put(H, f'{c}{r}', f.format(c=c), BLACK, fmt)
    put(H, 'B16', 'Balance sheet (as of period end)', BOLD)
    bal = [(17, 'assetsCurrent', 'Total current assets'), (18, 'cash', 'Cash and cash equivalents'), (19, 'shortTermInvestments', 'Short-term investments'), (20, 'liabilitiesCurrent', 'Total current liabilities'),
           (21, 'currentDebt', 'Current maturities of debt'), (22, 'shortTermBorrowings', 'Short-term borrowings'), (23, 'noncurrentDebt', 'Long-term debt'), (24, 'pensionLiability', 'Accrued pension liabilities'), (25, 'nci', 'Noncontrolling interests')]
    bal_cols = [('C', prior_fy)] + list(zip(cols_fy, fy)) + [('G', ttm_end)]
    for r, key, label in bal:
        put(H, f'B{r}', label)
        for c, end in bal_cols:
            ref = SR(key, 'instant', end) if end else None
            src_ok = ref and S[f"H{idx[(key, 'instant', end)]}"].value is not None
            put(H, f'{c}{r}', f'={ref}' if src_ok else 0, GREEN if src_ok else BLUE, MM, comment=None if src_ok else 'Not reported as a separate line — 0')
    put(H, 'B26', 'Operating working capital', BOLD)
    for c, _ in bal_cols: put(H, f'{c}26', f'=({c}17-{c}18-{c}19)-({c}20-{c}21-{c}22)', BLACK, MM)
    put(H, 'A26', 'OWC = (current assets − cash − ST investments) − (current liabilities − current debt − ST borrowings)', SMALL)
    put(H, 'B27', 'Increase in operating working capital')
    for prev, c in zip(['C', 'D', 'E'], cols_fy): put(H, f'{c}27', f'={c}26-{prev}26', BLACK, MM)
    put(H, 'B28', 'Operating working capital (% of revenue)')
    for c in cols_fy + ['G']: put(H, f'{c}28', f'={c}26/{c}5', BLACK, PCT2)
    put(H, 'B29', 'Unlevered free cash flow (historical)', BOLD)
    for c in cols_fy: put(H, f'{c}29', f'={c}6*(1-{c}13)+{c}7-{c}8-{c}27', BLACK, MM)
    put(H, 'B30', 'Total debt')
    for c, _ in bal_cols: put(H, f'{c}30', f'={c}21+{c}22+{c}23', BLACK, MM)
    for c in 'CDEFG': H[f'{c}26'].border = TOP; H[f'{c}29'].border = TOP
    H.column_dimensions['A'].width = 3; H.column_dimensions['B'].width = 40
    for c in 'CDEFG': H.column_dimensions[c].width = 16
    H.freeze_panes = 'C5'

    # ------------------------------------------------------------------ Assumptions
    put(A, 'A1', f"{a['subject']['name']} — assumptions", TITLE)
    put(A, 'A2', 'Yellow cells are the levers: change them and every sheet recalculates. Column E shows the historical figure each assumption is anchored to.', SMALL)
    header(A, 4, ['', 'Item', 'Value', 'Kind', 'Historical reference', 'Basis'])
    shares_latest = a['subject']['filingPeriod']['shares']['period']['end']
    put(A, 'B5', 'Valuation date'); put(A, 'C5', to_date(a['asOf']), BLUE, DATE); put(A, 'D5', 'Input')
    put(A, 'B6', 'Price date'); put(A, 'C6', f"=Sources!F{r_price}", GREEN, DATE); put(A, 'D6', 'Reported')
    put(A, 'B7', 'Share price ($)'); put(A, 'C7', f"=Sources!H{r_price}", GREEN, USD); put(A, 'D7', 'Reported')
    put(A, 'B8', 'Shares outstanding (millions)'); put(A, 'C8', f"={SR('sharesOutstanding', 'instant', shares_latest)}", GREEN, MM1); put(A, 'D8', 'Reported')
    put(A, 'F8', f"Cover page of the latest 10-Q, as of {shares_latest} — the count closest to the valuation date")
    put(A, 'B9', 'Base period end (latest balance sheet)'); put(A, 'C9', to_date(ttm_end), BLUE, DATE); put(A, 'D9', 'Reported')
    asm = a['assumptions']; prov = a['provenance']
    rows = [(11, 'revenueGrowth', 'Revenue growth (years 1–5, per year)', f"=(Historical!F5/Historical!D5)^(1/2)-1", PCT2),
            (12, 'ebitMargin', 'Operating margin', '=AVERAGE(Historical!D12:F12)', PCT2), (13, 'taxRate', 'Tax rate', '=AVERAGE(Historical!D13:F13)', PCT2),
            (14, 'daPct', 'D&A (% of revenue)', '=AVERAGE(Historical!D14:F14)', PCT2), (15, 'capexPct', 'Capital expenditures (% of revenue)', '=AVERAGE(Historical!D15:F15)', PCT2),
            (16, 'owcPct', 'Operating working capital (% of revenue)', '=Historical!G28', PCT2), (17, 'terminalGrowth', 'Terminal growth', None, PCT2)]
    for r, k, label, hist, fmt in rows:
        put(A, f'B{r}', label); put(A, f'C{r}', asm[k], BLUE, fmt, YELLOW); put(A, f'D{r}', 'Assumption')
        if hist: put(A, f'E{r}', hist, GREEN, fmt)
        put(A, f'F{r}', prov[k]['basis'])
    w = a['wacc']
    put(A, 'B19', 'Cost of capital', BOLD)
    put(A, 'B20', 'Risk-free rate (10-year Treasury)'); put(A, 'C20', f"=Sources!H{r_rf}", GREEN, PCT2); put(A, 'D20', 'Reported')
    put(A, 'B21', 'Beta (bottom-up, relevered)'); put(A, 'C21', "=Peers!C12*(1+(1-C13)*C27/C26)", GREEN, '0.00'); put(A, 'D21', 'Calculated'); put(A, 'F21', a['beta']['note'])
    put(A, 'B22', 'Equity risk premium'); put(A, 'C22', w['erp'], BLUE, PCT2, YELLOW); put(A, 'D22', 'Assumption'); put(A, 'F22', a['notes']['erp'])
    put(A, 'B23', 'Cost of equity'); put(A, 'C23', '=C20+C21*C22', BLACK, PCT2); put(A, 'D23', 'Calculated')
    put(A, 'B24', 'Pre-tax cost of debt'); put(A, 'C24', '=Historical!G11/Historical!G30', GREEN, PCT2); put(A, 'D24', 'Calculated'); put(A, 'F24', 'TTM interest expense ÷ total debt at the latest balance sheet')
    put(A, 'B25', 'After-tax cost of debt'); put(A, 'C25', '=C24*(1-C13)', BLACK, PCT2); put(A, 'D25', 'Calculated')
    put(A, 'B26', 'Market value of equity ($mm)'); put(A, 'C26', '=C7*C8', BLACK, MM); put(A, 'D26', 'Calculated')
    put(A, 'B27', 'Total debt ($mm)'); put(A, 'C27', '=Historical!G30', GREEN, MM); put(A, 'D27', 'Reported')
    put(A, 'B28', 'Weight of equity'); put(A, 'C28', '=C26/(C26+C27)', BLACK, PCT); put(A, 'D28', 'Calculated')
    put(A, 'B29', 'WACC'); put(A, 'C29', '=C28*C23+(1-C28)*C25', BLACK, PCT2, YELLOW); put(A, 'D29', 'Calculated'); put(A, 'F29', 'Overwrite with a number to test a different discount rate (the web view does the same).')
    put(A, 'B31', 'Equity bridge items ($mm, latest balance sheet)', BOLD)
    put(A, 'B32', 'Cash and short-term investments'); put(A, 'C32', '=Historical!G18+Historical!G19', GREEN, MM)
    put(A, 'B33', 'Total debt'); put(A, 'C33', '=Historical!G30', GREEN, MM)
    put(A, 'B34', 'Accrued pension liabilities (pre-tax)'); put(A, 'C34', '=Historical!G24', GREEN, MM)
    put(A, 'B35', 'Pension claim after tax'); put(A, 'C35', '=C34*(1-C13)', BLACK, MM); put(A, 'F35', a['notes']['pension'])
    put(A, 'B36', 'Noncontrolling interests'); put(A, 'C36', '=Historical!G25', GREEN, MM)
    put(A, 'B37', 'Other claims (pension after tax + noncontrolling interests)'); put(A, 'C37', '=C35+C36', BLACK, MM)
    A.column_dimensions['A'].width = 3; A.column_dimensions['B'].width = 44; A.column_dimensions['C'].width = 14; A.column_dimensions['D'].width = 13; A.column_dimensions['E'].width = 20; A.column_dimensions['F'].width = 110

    # ------------------------------------------------------------------ DCF
    def dcf_block(ws, top, growth_ref):
        """Five-year DCF starting at row `top`; returns dict of key row numbers."""
        r = {k: top + i for i, k in enumerate(['year', 'end', 'tau', 'rev', 'ebit', 'tax', 'nopat', 'da', 'capex', 'owc', 'dowc', 'ufcf', 'df', 'pv'])}
        labels = {'year': 'Forecast year', 'end': 'Period end', 'tau': 'Years from valuation date', 'rev': 'Revenue', 'ebit': 'Operating income', 'tax': 'Taxes on operating income', 'nopat': 'NOPAT',
                  'da': '+ Depreciation & amortization', 'capex': '− Capital expenditures', 'owc': 'Operating working capital', 'dowc': '− Increase in operating working capital', 'ufcf': 'Unlevered free cash flow', 'df': 'Discount factor', 'pv': 'Present value'}
        for k, rr in r.items(): put(ws, f'B{rr}', labels[k], BOLD if k in ('ufcf',) else BLACK)
        put(ws, f"C{r['year']}", 0); put(ws, f"C{r['end']}", '=Assumptions!$C$9', GREEN, DATE)
        put(ws, f"C{r['rev']}", '=Historical!G5', GREEN, MM); put(ws, f"C{r['owc']}", '=Historical!G26', GREEN, MM)
        for i, c in enumerate('DEFGH'):
            p = 'CDEFG'[i]
            put(ws, f"{c}{r['year']}", i + 1)
            put(ws, f"{c}{r['end']}", f"=EDATE({p}{r['end']},12)", BLACK, DATE)
            put(ws, f"{c}{r['tau']}", f"=({c}{r['end']}-Assumptions!$C$5)/365.25", BLACK, '0.000')
            put(ws, f"{c}{r['rev']}", f"={p}{r['rev']}*(1+{growth_ref})", BLACK, MM)
            put(ws, f"{c}{r['ebit']}", f"={c}{r['rev']}*Assumptions!$C$12", BLACK, MM)
            put(ws, f"{c}{r['tax']}", f"={c}{r['ebit']}*Assumptions!$C$13", BLACK, MM)
            put(ws, f"{c}{r['nopat']}", f"={c}{r['ebit']}-{c}{r['tax']}", BLACK, MM)
            put(ws, f"{c}{r['da']}", f"={c}{r['rev']}*Assumptions!$C$14", BLACK, MM)
            put(ws, f"{c}{r['capex']}", f"={c}{r['rev']}*Assumptions!$C$15", BLACK, MM)
            put(ws, f"{c}{r['owc']}", f"={c}{r['rev']}*Assumptions!$C$16", BLACK, MM)
            put(ws, f"{c}{r['dowc']}", f"={c}{r['owc']}-{p}{r['owc']}", BLACK, MM)
            put(ws, f"{c}{r['ufcf']}", f"={c}{r['nopat']}+{c}{r['da']}-{c}{r['capex']}-{c}{r['dowc']}", BLACK, MM)
            put(ws, f"{c}{r['df']}", f"=1/(1+Assumptions!$C$29)^{c}{r['tau']}", BLACK, '0.0000')
            put(ws, f"{c}{r['pv']}", f"={c}{r['ufcf']}*{c}{r['df']}", BLACK, MM)
            ws[f"{c}{r['ufcf']}"].border = TOP
        return r

    put(D, 'A1', f"{a['subject']['name']} — discounted cash flow ($ millions)", TITLE)
    put(D, 'A2', 'UFCF = operating income × (1 − tax) + D&A − capital expenditures − increase in operating working capital. Year 1 starts after the latest balance sheet; cash flows are discounted from the valuation date to each year end (end-of-period).', SMALL)
    header(D, 4, ['', '', 'Base (TTM)', 'Year 1', 'Year 2', 'Year 3', 'Year 4', 'Year 5'])
    dr = dcf_block(D, 5, 'Assumptions!$C$11')
    b0 = dr['pv'] + 2
    lines = [('PV of forecast cash flows', f"=SUM(D{dr['pv']}:H{dr['pv']})", MM), ('Terminal value (perpetual growth)', f"=H{dr['ufcf']}*(1+Assumptions!$C$17)/(Assumptions!$C$29-Assumptions!$C$17)", MM),
             ('PV of terminal value', f"=D{b0 + 1}*H{dr['df']}", MM), ('Enterprise value', f"=D{b0}+D{b0 + 2}", MM), ('+ Cash and short-term investments', '=Assumptions!C32', MM),
             ('− Total debt', '=Assumptions!C33', MM), ('− Other claims (pension after tax, noncontrolling interests)', '=Assumptions!C37', MM),
             ('Equity value', f"=D{b0 + 3}+D{b0 + 4}-D{b0 + 5}-D{b0 + 6}", MM), ('Shares outstanding (millions)', '=Assumptions!C8', MM1), ('Value per share ($)', f"=D{b0 + 7}/D{b0 + 8}", USD),
             ('Share price ($)', '=Assumptions!C7', USD), ('Value vs price', f"=D{b0 + 9}/D{b0 + 10}-1", PCT), ('Terminal value share of EV', f"=D{b0 + 2}/D{b0 + 3}", PCT),
             ('WACC exceeds terminal growth?', '=IF(Assumptions!C29>Assumptions!C17,"Yes","NO — model invalid")', None),
             ('Web view value per share ($, for comparison)', a['dcf']['perShare'], USD), ('Difference vs web view ($)', f"=D{b0 + 9}-D{b0 + 14}", '0.0000')]
    for i, (label, f, fmt) in enumerate(lines):
        rr = b0 + i
        put(D, f'B{rr}', label, BOLD if label in ('Enterprise value', 'Equity value', 'Value per share ($)') else BLACK)
        put(D, f'D{rr}', f, GREEN if isinstance(f, str) and f.startswith('=Assumptions') else (BLUE if not isinstance(f, str) else BLACK), fmt)
    D[f'D{b0 + 14}'].comment = Comment('Value computed by the web app from the same inputs, for the agreement check.', 'Dividend Radar')
    VPS = f"DCF!$D${b0 + 9}"
    D.column_dimensions['A'].width = 3; D.column_dimensions['B'].width = 52
    for c in 'CDEFGH': D.column_dimensions[c].width = 14

    # ------------------------------------------------------------------ Reverse DCF
    rv = a['reverse']
    put(R, 'A1', 'Reverse DCF — the revenue growth the share price implies', TITLE)
    put(R, 'A2', 'Same model as the DCF sheet with one change: revenue growth is the solved rate below. All other assumptions are linked to the Assumptions sheet and held fixed. To re-solve in Excel: Data › What-If Analysis › Goal Seek, set C8 to 0 by changing C5.', SMALL)
    put(R, 'B5', 'Solved revenue growth (years 1–5)'); put(R, 'C5', rv.get('growth'), BLUE, '0.0000%', YELLOW, comment='Solved by bisection in the web app (search range −20% to +40%).')
    put(R, 'B6', 'Implied value per share ($)'); put(R, 'B7', 'Share price ($)'); put(R, 'C7', '=Assumptions!C7', GREEN, USD)
    put(R, 'B8', 'Difference ($)'); put(R, 'B9', 'Reproduces the price within one cent?')
    put(R, 'B10', 'Historical revenue CAGR (for comparison)'); put(R, 'C10', '=Assumptions!E11', GREEN, PCT2)
    header(R, 12, ['', '', 'Base (TTM)', 'Year 1', 'Year 2', 'Year 3', 'Year 4', 'Year 5'])
    rr_ = dcf_block(R, 13, '$C$5')
    rb = rr_['pv'] + 2
    rlines = [('PV of forecast cash flows', f"=SUM(D{rr_['pv']}:H{rr_['pv']})"), ('PV of terminal value', f"=H{rr_['ufcf']}*(1+Assumptions!$C$17)/(Assumptions!$C$29-Assumptions!$C$17)*H{rr_['df']}"),
              ('Enterprise value', f'=D{rb}+D{rb + 1}'), ('Equity value', f'=D{rb + 2}+Assumptions!C32-Assumptions!C33-Assumptions!C37')]
    for i, (label, f) in enumerate(rlines): put(R, f'B{rb + i}', label); put(R, f'D{rb + i}', f, BLACK, MM)
    put(R, 'C6', f'=D{rb + 3}/Assumptions!C8', BLACK, USD)
    put(R, 'C8', '=C6-C7', BLACK, '0.000000')
    put(R, 'C9', '=IF(ABS(C8)<0.01,"Yes","No")', BLACK)
    put(R, 'E5', 'Held fixed:', BOLD)
    for i, (lbl, ref) in enumerate([('Operating margin', 'C12'), ('Tax rate', 'C13'), ('D&A % revenue', 'C14'), ('Capex % revenue', 'C15'), ('OWC % revenue', 'C16'), ('WACC', 'C29'), ('Terminal growth', 'C17')]):
        put(R, f'F{5 + i}', lbl); put(R, f'G{5 + i}', f'=Assumptions!{ref}', GREEN, PCT2)
    R.column_dimensions['A'].width = 3; R.column_dimensions['B'].width = 44
    for c in 'CDEFGH': R.column_dimensions[c].width = 15
    R.column_dimensions['F'].width = 18

    # ------------------------------------------------------------------ Peers
    put(P, 'A1', 'Peers — bottom-up beta and implied growth', TITLE)
    put(P, 'A2', f"{a['notes']['peers']} Raw betas: two-year weekly regressions against SPY to {a['priceDate']} (calculated by the app from daily closes).", SMALL)
    header(P, 4, ['', 'Company', 'Raw beta', 'Adjusted beta (0.67×raw + 0.33)', 'Debt / equity (market)', 'Tax rate', 'Unlevered beta'])
    tax_by = {t: a['assumptions']['taxRate']}
    for i, b in enumerate(a['beta']['rows']):
        r = 5 + i
        put(P, f'B{r}', b['ticker']); put(P, f'C{r}', b['raw'], BLUE, '0.000'); put(P, f'D{r}', f'=0.67*C{r}+0.33', BLACK, '0.000')
        put(P, f'E{r}', b['debtToEquity'], BLUE, '0.000')
        peer_tax = next((p['ebitMargin'] for p in []), None)
        put(P, f'F{r}', None)
        put(P, f'G{r}', f'=D{r}/(1+(1-F{r})*E{r})', BLACK, '0.000')
    # tax rates per company (from each company's three-year average effective rate, computed by the app)
    taxes = a.get('peerTaxRates', {})
    for i, b in enumerate(a['beta']['rows']):
        put(P, f'F{5 + i}', taxes.get(b['ticker'], a['assumptions']['taxRate']), BLUE, PCT)
    last = 4 + len(a['beta']['rows'])
    put(P, 'B12', 'Median unlevered beta', BOLD); put(P, 'C12', f'=MEDIAN(G5:G{last})', BLACK, '0.000')
    header(P, 15, ['', 'Company', 'Historical revenue CAGR', 'TTM growth', 'Implied growth (reverse DCF)', 'WACC', 'Operating margin', 'Market cap ($mm)'])
    put(P, 'B16', f"{t} (this model)", BOLD); put(P, 'C16', '=Assumptions!E11', GREEN, PCT); put(P, 'E16', "='Reverse DCF'!C5", GREEN, PCT); put(P, 'F16', '=Assumptions!C29', GREEN, PCT2); put(P, 'G16', '=Assumptions!C12', GREEN, PCT); put(P, 'H16', '=Assumptions!C26', GREEN, MM)
    put(P, 'D16', a['ttm']['revenue'] / a['history'][-1]['revenue'] - 1, BLUE, PCT)
    for i, pr in enumerate(a['peers']):
        r = 17 + i
        put(P, f'B{r}', f"{pr['ticker']} {pr['name']}"); put(P, f'C{r}', pr['historicalCagr'], BLUE, PCT); put(P, f'D{r}', pr['ttmGrowth'], BLUE, PCT)
        put(P, f'E{r}', pr['impliedGrowth'], BLUE, PCT); put(P, f'F{r}', pr['wacc'], BLUE, PCT2); put(P, f'G{r}', pr['ebitMargin'], BLUE, PCT); put(P, f'H{r}', (pr['marketCap'] or 0) / 1e6, BLUE, MM)
        if pr.get('costOfDebtBasis', '').startswith('median'): P[f'F{r}'].comment = Comment('Interest expense not reported separately in this company\'s structured data: pre-tax cost of debt = median of the comparable companies (assumption).', 'Dividend Radar')
    put(P, f'B{18 + len(a["peers"])}', "Peer rows are computed by the app with the same method (each company's own three fiscal years, balance sheet and price). Values entered as computed.", SMALL)
    P.column_dimensions['A'].width = 3; P.column_dimensions['B'].width = 40
    for c in 'CDEFGH': P.column_dimensions[c].width = 18

    # ------------------------------------------------------------------ Acquisitions
    acq = a['acquisition']; cfg = acq['config']; T = [x for x in acq['targets'] if x['status'] == 'ok']
    put(Q, 'A1', f"Acquisition pitch — {a['subject']['name']} as a hypothetical buyer", TITLE)
    put(Q, 'A2', f"Prices on {a['priceDate']}; financials are trailing twelve months to each target's latest filing. Walk-away equity value = standalone equity value + PV of after-tax synergies − PV of after-tax integration costs − value retained for the buyer.", SMALL)
    put(Q, 'B4', 'Deal assumptions', BOLD)
    da_rows = [(5, 'Run-rate pre-tax synergies (% of target revenue)', cfg['runRateSynergyPctOfTargetRevenue'], PCT, cfg['synergyNote']), (6, 'Integration costs (× run-rate synergies)', cfg['integrationCostMultiple'], '0.0"x"', cfg['integrationNote']),
               (7, 'Share of net synergy value the buyer keeps', cfg['buyerRetainedShare'], PCT, cfg['retainedNote']), (8, 'Typical control premium', cfg['proposedPremium'], PCT, cfg['proposedPremiumNote'])]
    for r, l, v, fmt, note in da_rows: put(Q, f'B{r}', l); put(Q, f'C{r}', v, BLUE, fmt, YELLOW); put(Q, f'D{r}', note, SMALL)
    put(Q, 'B9', "Buyer's WACC"); put(Q, 'C9', '=Assumptions!C29', GREEN, PCT2)
    put(Q, 'B10', 'Synergy growth after year 3'); put(Q, 'C10', '=Assumptions!C17', GREEN, PCT2)
    put(Q, 'B11', "Buyer's tax rate"); put(Q, 'C11', '=Assumptions!C13', GREEN, PCT2)
    put(Q, 'B12', 'PV factor for synergies (25%/75%/100% phase-in, then perpetuity)'); put(Q, 'C12', '=0.25/(1+C9)+0.75/(1+C9)^2+1/(1+C9)^3+(1+C10)/(C9-C10)/(1+C9)^3', BLACK, '0.000')
    put(Q, 'B13', 'PV factor for integration costs (60%/40%)'); put(Q, 'C13', '=0.6/(1+C9)+0.4/(1+C9)^2', BLACK, '0.000')
    header(Q, 15, ['', '$ millions unless stated', *[f"{x['ticker']}{' ★ recommended' if x['ticker'] == acq['recommended'] else ''}" for x in T]])
    tc = [get_column_letter(3 + i) for i in range(len(T))]
    qrows = [('name', 'Company'), ('price', 'Share price ($)'), ('pdate', 'Price date'), ('shares', 'Shares outstanding (millions)'), ('rev', 'Revenue (TTM)'), ('ebit', 'Operating income (TTM)'), ('da', 'D&A (TTM)'),
             ('debt', 'Total debt'), ('cash', 'Cash and short-term investments'), ('period', 'Financials through'), ('cagr', 'Revenue CAGR (three fiscal years)'),
             ('mcap', 'Market cap'), ('ev', 'Enterprise value'), ('ebitda', 'EBITDA (TTM)'), ('margin', 'Operating margin (TTM)'), ('evrev', 'EV / revenue'), ('evebitda', 'EV / EBITDA'), ('evebit', 'EV / EBIT'),
             ('blank', ''), ('runrate', 'Run-rate synergies, pre-tax'), ('pvsyn', 'PV of after-tax synergies'), ('integ', 'Integration costs, pre-tax'), ('pvinteg', 'PV of after-tax integration costs'), ('net', 'Net synergy value'),
             ('retained', 'Value retained for the buyer'), ('ceiling', 'Walk-away equity value'), ('ceilps', 'Walk-away price per share ($)'), ('ceilprem', 'Walk-away premium to price'),
             ('half', 'Walk-away per share — half the synergies ($)'), ('halfprem', 'Premium — half the synergies'), ('typical', 'Price at the typical premium ($)'),
             ('proposed', 'Proposed price: lower of typical premium and half-synergy ceiling ($)'), ('propprem', 'Proposed premium'), ('reqsyn', 'Synergies needed for the typical premium (% of revenue)')]
    qr = {k: 16 + i for i, (k, _) in enumerate(qrows)}
    for k, l in qrows: put(Q, f'B{qr[k]}', l, BOLD if k in ('ceilps', 'proposed') else BLACK)
    for c, x in zip(tc, T):
        g = lambda k: f'{c}{qr[k]}'
        put(Q, g('name'), x['name']); put(Q, g('price'), x['price']['close'], BLUE, USD); put(Q, g('pdate'), to_date(x['price']['date']), BLUE, DATE)
        put(Q, g('shares'), x['shares'] / 1e6, BLUE, MM1); put(Q, g('rev'), x['revenueTtm'] / 1e6, BLUE, MM1); put(Q, g('ebit'), x['ebitTtm'] / 1e6, BLUE, MM1); put(Q, g('da'), (x['daTtm'] or 0) / 1e6, BLUE, MM1)
        put(Q, g('debt'), x['debt'] / 1e6, BLUE, MM1); put(Q, g('cash'), x['cash'] / 1e6, BLUE, MM1); put(Q, g('period'), to_date(x['financialPeriod']), BLUE, DATE); put(Q, g('cagr'), x['revenueCagr'], BLUE, PCT)
        Q[g('rev')].comment = Comment('Trailing twelve months from the target\'s SEC filings (company facts), retrieved by the app; see the web view\'s source list.', 'Dividend Radar')
        put(Q, g('mcap'), f"={g('price')}*{g('shares')}", BLACK, MM); put(Q, g('ev'), f"={g('mcap')}+{g('debt')}-{g('cash')}", BLACK, MM)
        put(Q, g('ebitda'), f"={g('ebit')}+{g('da')}", BLACK, MM1); put(Q, g('margin'), f"={g('ebit')}/{g('rev')}", BLACK, PCT)
        put(Q, g('evrev'), f"={g('ev')}/{g('rev')}", BLACK, MULT); put(Q, g('evebitda'), f'=IF({g("ebitda")}>0,{g("ev")}/{g("ebitda")},"n/m")', BLACK, MULT); put(Q, g('evebit'), f'=IF({g("ebit")}>0,{g("ev")}/{g("ebit")},"n/m")', BLACK, MULT)
        put(Q, g('runrate'), f"=$C$5*{g('rev')}", BLACK, MM1); put(Q, g('pvsyn'), f"={g('runrate')}*(1-$C$11)*$C$12", BLACK, MM1)
        put(Q, g('integ'), f"=$C$6*{g('runrate')}", BLACK, MM1); put(Q, g('pvinteg'), f"={g('integ')}*(1-$C$11)*$C$13", BLACK, MM1)
        put(Q, g('net'), f"={g('pvsyn')}-{g('pvinteg')}", BLACK, MM1); put(Q, g('retained'), f"=MAX(0,{g('net')})*$C$7", BLACK, MM1)
        put(Q, g('ceiling'), f"={g('mcap')}+{g('net')}-{g('retained')}", BLACK, MM); put(Q, g('ceilps'), f"={g('ceiling')}/{g('shares')}", BLACK, USD); put(Q, g('ceilprem'), f"={g('ceilps')}/{g('price')}-1", BLACK, PCT)
        half_net = f"(0.5*{g('pvsyn')}-{g('pvinteg')})"
        put(Q, g('half'), f"=({g('mcap')}+{half_net}-MAX(0,{half_net})*$C$7)/{g('shares')}", BLACK, USD); put(Q, g('halfprem'), f"={g('half')}/{g('price')}-1", BLACK, PCT)
        put(Q, g('typical'), f"={g('price')}*(1+$C$8)", BLACK, USD); put(Q, g('proposed'), f"=MIN({g('typical')},{g('half')})", BLACK, USD); put(Q, g('propprem'), f"={g('proposed')}/{g('price')}-1", BLACK, PCT)
        put(Q, g('reqsyn'), f"={g('mcap')}*$C$8/((1-$C$7)*{g('rev')}*(1-$C$11)*($C$12-$C$6*$C$13))", BLACK, PCT)
    rr = qr['reqsyn'] + 2
    put(Q, f'B{rr}', 'Strategic fit and integration risk', BOLD)
    for i, x in enumerate(T):
        put(Q, f'B{rr + 1 + i * 3}', f"{x['ticker']}: need addressed — {(x.get('need') or {}).get('need', '')}. {x.get('fit', '')}")
        put(Q, f'B{rr + 2 + i * 3}', 'Evidence: ' + ' | '.join(f"[{e['type']}] {e['text']} ({e['source']}: {e['url']})" for e in x['evidence']), SMALL)
        put(Q, f'B{rr + 3 + i * 3}', f"Integration risk: {x.get('integrationRisk', '')}", SMALL)
    put(Q, f'B{rr + 2 + len(T) * 3}', f"Recommendation: {acq['recommended']}. Rule: {acq['recommendationRule']}", BOLD)
    Q.column_dimensions['A'].width = 3; Q.column_dimensions['B'].width = 62
    for c in tc: Q.column_dimensions[c].width = 22

    # ------------------------------------------------------------------ Earnings quality
    eq = a['earningsQuality']
    put(E, 'A1', 'Earnings quality — net income vs operating cash flow, same quarter a year earlier ($ millions)', TITLE)
    put(E, 'A2', eq['method'], SMALL)
    header(E, 4, ['', 'Quarter', 'Quarter end', 'Net income', 'Net income basis', 'OCF year-to-date', 'Prior YTD in same fiscal year', 'Operating cash flow (quarter)', 'Δ net income vs year ago', 'Δ OCF vs year ago', 'Flag', 'Finding', 'Filing'])
    qs = eq['quarters']
    cmp_by = {c['label']: c for c in eq['comparisons']}
    for i, qq in enumerate(qs):
        r = 5 + i
        put(E, f'B{r}', qq['label']); put(E, f'C{r}', to_date(qq['end']), BLUE, DATE); put(E, f'D{r}', qq['ni'] / 1e6, BLUE, MM)
        put(E, f'E{r}', qq['niBasis']['formula'], SMALL)
        srcs = qq['ocfBasis']['sources']
        put(E, f'F{r}', srcs[0]['value'] / 1e6, BLUE, MM)
        put(E, f'G{r}', (srcs[1]['value'] / 1e6) if len(srcs) > 1 else 0, BLUE, MM)
        put(E, f'H{r}', f'=F{r}-G{r}', BLACK, MM)
        if i >= 4 and qs[i - 4]['q'] == qq['q'] and qs[i - 4]['fy'] == qq['fy'] - 1:
            put(E, f'I{r}', f'=D{r}-D{r - 4}', BLACK, MM); put(E, f'J{r}', f'=H{r}-H{r - 4}', BLACK, MM)
            put(E, f'K{r}', f'=IF(AND(I{r}>0,J{r}<0),"FLAG","")', BLACK)
        c = cmp_by.get(qq['label'])
        if c and c.get('flag'): put(E, f'L{r}', f"{c.get('classification', '')}: {c.get('why', '')}", SMALL)
        url = (qq.get('filing') or {}).get('url')
        if url:
            cc = put(E, f'M{r}', srcs[0]['form'] + ' ' + srcs[0]['filed']); cc.hyperlink = url; cc.font = Font(name='Arial', size=10, color='0563C1', underline='single')
    E.column_dimensions['A'].width = 3; E.column_dimensions['B'].width = 13; E.column_dimensions['E'].width = 26; E.column_dimensions['L'].width = 90
    for c in 'CDFGHIJ': E.column_dimensions[c].width = 15

    # ------------------------------------------------------------------ Audit (live checks)
    put(AU, 'A1', 'Audit — live checks (TRUE = passes)', TITLE)
    put(AU, 'A2', 'These formulas re-test the model\'s key relationships whenever it recalculates. scripts/audit_workbook.py runs the same checks plus formula-pattern and broken-reference checks from outside Excel.', SMALL)
    header(AU, 4, ['', 'Check', 'Cell', 'Expected relationship', 'Passes?'])
    checks = []
    for r, key, label in flow[:4]:
        for c, end in zip(cols_fy, fy):
            ref = SR(key, 'FY', end)
            if ref: checks.append((f'{label} FY{end[:4]} equals Sources', f'Historical!{c}{r}', f'equals {ref}', f'=ABS(Historical!{c}{r}-{ref})<0.5'))
    checks.append(('Shares outstanding come from the latest cover page', 'Assumptions!C8', f"equals {SR('sharesOutstanding', 'instant', shares_latest)} (cover page as of {shares_latest})", f"=ABS(Assumptions!C8-{SR('sharesOutstanding', 'instant', shares_latest)})<0.001"))
    for c in 'DEFGH':
        checks.append((f'UFCF identity, {c}', f'DCF!{c}{dr["ufcf"]}', 'NOPAT + D&A − capex − increase in OWC', f'=ABS(DCF!{c}{dr["ufcf"]}-(DCF!{c}{dr["nopat"]}+DCF!{c}{dr["da"]}-DCF!{c}{dr["capex"]}-DCF!{c}{dr["dowc"]}))<0.001'))
    checks.append(('No error values in the DCF', 'DCF!C5:H40', 'no error values (reference, division or type errors)', '=SUMPRODUCT(--ISERROR(DCF!C5:H40))=0'))
    checks.append(('WACC exceeds terminal growth', 'Assumptions!C29', '> Assumptions!C17', '=Assumptions!C29>Assumptions!C17'))
    checks.append(('Excel value per share agrees with the web view', VPS.replace('$', ''), 'within $0.01', f'=ABS({VPS}-DCF!D{b0 + 14})<0.01'))
    checks.append(('Reverse DCF reproduces the price', "'Reverse DCF'!C6", 'within $0.01', "=ABS('Reverse DCF'!C8)<0.01"))
    for i, (name, cell, rel, f) in enumerate(checks):
        r = 5 + i
        put(AU, f'B{r}', name); put(AU, f'C{r}', cell); put(AU, f'D{r}', rel); put(AU, f'E{r}', f)
    put(AU, f'B{6 + len(checks)}', 'All checks pass', BOLD); put(AU, f'E{6 + len(checks)}', f'=AND(E5:E{4 + len(checks)})', BLACK)
    AU.column_dimensions['A'].width = 3; AU.column_dimensions['B'].width = 52; AU.column_dimensions['C'].width = 18; AU.column_dimensions['D'].width = 58; AU.column_dimensions['E'].width = 10

    path = os.path.join(out_dir, f'{t}_valuation_model.xlsx')
    wb.calculation.fullCalcOnLoad = True  # Excel computes every formula when the file opens
    wb.save(path)
    layout = {'dcf': dr, 'bridgeTop': b0, 'valuePerShare': VPS, 'reverse': {'growth': "'Reverse DCF'!C5", 'implied': "'Reverse DCF'!C6"}, 'sourcesIndex': {f'{k[0]}|{k[1]}|{k[2]}': v for k, v in idx.items()},
              'sharesLatestRow': idx[('sharesOutstanding', 'instant', shares_latest)], 'shareRows': {sh['end']: idx.get(('sharesOutstanding', 'instant', sh['end'])) for sh in a['shareHistory']},
              'historical': {'flowRows': {k: r for r, k, _ in flow}, 'fyCols': dict(zip(fy, cols_fy)), 'balRows': {k: r for r, k, _ in bal}}, 'valuationDate': a['asOf'], 'webValuePerShare': a['dcf']['perShare'],
              'webImpliedGrowth': rv.get('growth'), 'price': a['base']['price']}
    with open(os.path.join(out_dir, f'{t}_workbook_layout.json'), 'w') as f: json.dump(layout, f, indent=1)
    return path

if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('--url'); ap.add_argument('--file'); ap.add_argument('--out', default='exports')
    x = ap.parse_args()
    if x.file: data = json.load(open(x.file))
    else: data = json.load(urllib.request.urlopen(x.url or 'http://localhost:3000/api/valuation/LMT'))
    print(build(data, x.out))
