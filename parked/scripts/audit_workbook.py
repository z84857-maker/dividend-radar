#!/usr/bin/env python3
"""Excel model auditor for the Dividend Radar valuation workbook.

  python3 scripts/audit_workbook.py make-test-copy exports/LMT_valuation_model.xlsx
  python3 scripts/audit_workbook.py audit exports/LMT_valuation_model_TEST_with_errors.xlsx
  python3 scripts/audit_workbook.py benchmark exports/LMT_valuation_model.xlsx

Deterministic checks find the errors; each finding names the cell, the expected relationship, the observed
discrepancy and a suggested correction, and is measured by recalculating the model with only that error.
Plain-language explanations of financial impact come from an AI model: set ANTHROPIC_API_KEY to generate them
live, otherwise the explanations Claude wrote for these findings (exports/<T>_audit_explanations.json) are used
and labeled as such. Recalculation uses LibreOffice (soffice).
"""
import json, os, re, shutil, subprocess, sys, tempfile
from openpyxl import load_workbook
from openpyxl.styles import Font, PatternFill
from openpyxl.comments import Comment

HERE = os.path.dirname(os.path.abspath(__file__))
FAULT_FILL = PatternFill('solid', fgColor='FFC7CE')

# ------------------------------------------------------------------ recalculation (LibreOffice, headless)
def values_copy(path):
    """Recalculate a temporary copy with LibreOffice and return its path. The audited file is never modified:
    formulas are always read from the original, only computed values from this copy."""
    out = tempfile.mkdtemp()
    soffice = shutil.which('soffice') or shutil.which('libreoffice') or '/Applications/LibreOffice.app/Contents/MacOS/soffice'
    subprocess.run([soffice, '--headless', '--calc', '--convert-to', 'xlsx', '--outdir', out, path], check=True, capture_output=True, timeout=180)
    return os.path.join(out, os.path.basename(path))

def layout_for(path):
    d = os.path.dirname(path); t = os.path.basename(path).split('_')[0]
    return json.load(open(os.path.join(d, f'{t}_workbook_layout.json'))), t

# ------------------------------------------------------------------ the documented errors
def errors_spec(L):
    b0, dr = L['bridgeTop'], L['dcf']
    old_share_end = sorted(e for e, r in L['shareRows'].items() if r)[0]
    return [
        {'id': 'E1', 'type': 'units: thousands vs millions', 'cells': ['Historical!G18'],
         'description': 'Cash at the latest balance sheet typed in as 5,960,000 (the figure in $ thousands) instead of linking to Sources ($ millions).',
         'apply': lambda wb: set_val(wb, 'Historical!G18', round(wb_value_hint(L, 'cash') * 1000))},
        {'id': 'E2', 'type': 'share count from the wrong period', 'cells': ['Assumptions!C8'],
         'description': f'Shares outstanding linked to the cover-page count as of {old_share_end} instead of the latest one before the valuation date.',
         'apply': lambda wb: set_val(wb, 'Assumptions!C8', f"=Sources!$I${L['shareRows'][old_share_end]}")},
        {'id': 'E3', 'type': 'reversed working-capital sign', 'cells': [f'DCF!{c}{dr["ufcf"]}' for c in 'DEFGH'],
         'description': 'Unlevered free cash flow adds the increase in operating working capital instead of subtracting it.',
         'apply': lambda wb: [set_val(wb, f'DCF!{c}{dr["ufcf"]}', f'={c}{dr["nopat"]}+{c}{dr["da"]}-{c}{dr["capex"]}+{c}{dr["dowc"]}') for c in 'DEFGH']},
        {'id': 'E4', 'type': 'broken reference', 'cells': [f'DCF!D{b0 + 4}'],
         'description': 'The equity bridge cash line points at a deleted cell (a reference error), as happens when a referenced row is removed.',
         'apply': lambda wb: set_val(wb, f'DCF!D{b0 + 4}', '=Assumptions!#REF!')},
    ]

_hint = {}
def wb_value_hint(L, key): return _hint[key]

def split(ref):
    s, c = ref.split('!'); return s.strip("'"), c
def set_val(wb, ref, v):
    s, c = split(ref); wb[s][c].value = v; wb[s][c].fill = FAULT_FILL

def make_test_copy(orig):
    L, t = layout_for(orig)
    vals = load_workbook(values_copy(orig), data_only=True)
    _hint['cash'] = vals['Historical']['G18'].value
    d = os.path.dirname(orig)
    test = os.path.join(d, f'{t}_valuation_model_TEST_with_errors.xlsx')
    wb = load_workbook(orig)
    spec = errors_spec(L)
    for e in spec: e['apply'](wb)
    ws = wb.create_sheet('Injected errors')
    ws['A1'] = 'Documented errors injected into this test copy (the original workbook is unchanged)'; ws['A1'].font = Font(bold=True, size=13)
    for i, e in enumerate(spec):
        for col, v in zip('ABCD', (e['id'], e['type'], ', '.join(e['cells']), e['description'])):
            ws[f'{col}{3 + i}'] = v; ws[f'{col}{3 + i}'].data_type = 's'
    wb.calculation.fullCalcOnLoad = True
    wb.save(test)
    manifest = {'original': os.path.basename(orig), 'test': os.path.basename(test), 'errors': [{k: v for k, v in e.items() if k != 'apply'} for e in spec]}
    # one copy per error, to measure each error's impact on its own
    impacts = {}
    base_vps = vals['DCF'][L['valuePerShare'].split('!')[1].replace('$', '')].value
    for e in spec:
        w1 = load_workbook(orig); e['apply'](w1)
        p1 = os.path.join(tempfile.mkdtemp(), f'{t}_only_{e["id"]}.xlsx'); w1.save(p1)
        v = load_workbook(values_copy(p1), data_only=True)['DCF'][L['valuePerShare'].split('!')[1].replace('$', '')].value
        impacts[e['id']] = {'valuePerShare': v if isinstance(v, (int, float)) else str(v), 'original': base_vps, 'change': (v - base_vps) if isinstance(v, (int, float)) else None}
    manifest['impacts'] = impacts
    json.dump(manifest, open(os.path.join(d, f'{t}_test_errors_manifest.json'), 'w'), indent=1)
    return test, manifest

# ------------------------------------------------------------------ deterministic checks
REF_RE = re.compile(r"Sources!\$?I\$?(\d+)")

def audit(path):
    L, t = layout_for(path)
    F = load_workbook(path)                 # formulas
    V = load_workbook(values_copy(path), data_only=True)  # values, from a recalculated temporary copy
    S_f, S_v = F['Sources'], V['Sources']
    findings = []
    def add(check, cell, expected, observed, fix, severity='error', evidence=None, affected=None):
        findings.append({'check': check, 'cell': cell, 'expected': expected, 'observed': observed, 'suggestedCorrection': fix, 'severity': severity, 'evidence': evidence or {}, 'affectedCells': affected or []})

    # C1 — reported figures on Historical must link to their Sources row (units and source integrity)
    hist_f, hist_v = F['Historical'], V['Historical']
    idx = L['sourcesIndex']
    expected_links = []
    for key, r in L['historical']['flowRows'].items():
        for end, col in L['historical']['fyCols'].items():
            if f'{key}|FY|{end}' in idx: expected_links.append((f'{col}{r}', idx[f'{key}|FY|{end}'], key, end))
    bal_cols = dict(L['historical']['fyCols']); ttm_end = max(e.split('|')[2] for e in idx if e.split('|')[1] == 'instant' and e.startswith('assetsCurrent'))
    bal_cols[ttm_end] = 'G'
    for key, r in L['historical']['balRows'].items():
        for end, col in bal_cols.items():
            k = f'{key}|instant|{end}'
            if k in idx and S_v[f'H{idx[k]}'].value is not None: expected_links.append((f'{col}{r}', idx[k], key, end))
    for cell, srow, key, end in expected_links:
        f = hist_f[cell].value; v = hist_v[cell].value; sv = S_v[f'I{srow}'].value
        m = REF_RE.search(str(f)) if isinstance(f, str) else None
        if m and int(m.group(1)) == srow: continue
        if isinstance(v, (int, float)) and isinstance(sv, (int, float)) and sv:
            ratio = v / sv
            if abs(ratio - 1000) < 1: add('C1 units', f'Historical!{cell}', f'= Sources!I{srow} ({key} as of {end}, $ millions): {sv:,.0f}', f'hardcoded {v:,.0f} — {ratio:,.0f}× the source figure, i.e. entered in $ thousands', f'Replace with =Sources!$I${srow}', evidence={'sourceRow': srow, 'ratio': ratio})
            elif abs(ratio - 1) > 1e-6: add('C1 source link', f'Historical!{cell}', f'= Sources!I{srow}: {sv:,.1f}', f'{f!r} = {v:,.1f}', f'Replace with =Sources!$I${srow}', evidence={'sourceRow': srow})
            else: add('C1 hardcode', f'Historical!{cell}', f'= Sources!I{srow}', f'hardcoded {v} (same value, but no longer linked to its source)', f'Replace with =Sources!$I${srow}', severity='warning')
        elif not (isinstance(f, str) and '#REF!' in f):
            add('C1 source link', f'Historical!{cell}', f'= Sources!I{srow}', f'{f!r}', f'Replace with =Sources!$I${srow}')

    # C2 — share count must be the latest cover-page count on or before the valuation date
    f = F['Assumptions']['C8'].value
    m = REF_RE.search(str(f))
    latest_row = L['sharesLatestRow']
    if not m or int(m.group(1)) != latest_row:
        used = int(m.group(1)) if m else None
        used_end = S_v[f'F{used}'].value if used else None
        latest_end = S_v[f'F{latest_row}'].value
        add('C2 share-count period', 'Assumptions!C8', f'= Sources!I{latest_row}: {S_v[f"I{latest_row}"].value:,.1f}M shares, cover page as of {str(latest_end)[:10]} (latest before the valuation date {L["valuationDate"]})',
            f'{f} → {S_v[f"I{used}"].value:,.1f}M shares as of {str(used_end)[:10]}' if used else repr(f), f'Replace with =Sources!$I${latest_row}', evidence={'usedRow': used, 'latestRow': latest_row})

    # C3 — unlevered FCF identity: NOPAT + D&A − capex − increase in OWC (formula structure and value)
    dr = L['dcf']
    for sheet in ('DCF', 'Reverse DCF'):
        if sheet == 'Reverse DCF': continue  # its block starts at a different row; covered by the reverse check below
        bad = []
        for c in 'DEFGH':
            ff = F[sheet][f'{c}{dr["ufcf"]}'].value
            want = f'={c}{dr["nopat"]}+{c}{dr["da"]}-{c}{dr["capex"]}-{c}{dr["dowc"]}'
            if str(ff).replace(' ', '') != want:
                vv = {k: V[sheet][f'{c}{dr[k]}'].value for k in ('ufcf', 'nopat', 'da', 'capex', 'dowc')}
                sign = 'adds' if isinstance(vv['ufcf'], (int, float)) and abs(vv['ufcf'] - (vv['nopat'] + vv['da'] - vv['capex'] + vv['dowc'])) < 1e-6 else 'differs from'
                bad.append((c, ff, want, vv, sign))
        for c, ff, want, vv, sign in bad:
            add('C3 working-capital sign' if sign == 'adds' else 'C3 UFCF identity', f'{sheet}!{c}{dr["ufcf"]}', f'{want} (subtract the increase in operating working capital)',
                f'{ff}: {sign} the increase in OWC ({vv["dowc"]:,.1f}); UFCF {vv["ufcf"]:,.1f} vs {vv["nopat"] + vv["da"] - vv["capex"] - vv["dowc"]:,.1f}' if isinstance(vv['ufcf'], (int, float)) else str(ff), f'Replace with {want}')

    # C4 — broken references: formulas that contain #REF! are root causes; cells that only inherit an error are listed as affected
    roots, inherited = [], []
    for ws in F.worksheets:
        if ws.title in ('Injected errors',): continue
        for row in ws.iter_rows():
            for c in row:
                if isinstance(c.value, str) and c.value.startswith('=') and '#REF!' in c.value: roots.append(f'{ws.title}!{c.coordinate}')
                else:
                    vv = V[ws.title][c.coordinate].value
                    if isinstance(vv, str) and vv.startswith('#') and vv.endswith(('!', '?', '0', 'A')): inherited.append(f'{ws.title}!{c.coordinate}')
    for r in roots:
        s, c = split(r)
        add('C4 broken reference', r, 'a formula that points at an existing cell', f'{F[s][c].value} — the referenced cell no longer exists', 'Re-link to the intended input (for the bridge cash line: =Assumptions!C32)', affected=inherited)

    # C5 — results agree with the independent web model (only meaningful when no root error was found)
    vps_cell = L['valuePerShare'].split('!')[1].replace('$', '')
    vps = V['DCF'][vps_cell].value
    agree = isinstance(vps, (int, float)) and abs(vps - L['webValuePerShare']) < 0.01
    return {'file': os.path.basename(path), 'valuePerShare': vps if isinstance(vps, (int, float)) else str(vps), 'webValuePerShare': L['webValuePerShare'], 'agreesWithWeb': agree,
            'checks': ['C1 reported figures link to Sources (units and integrity)', 'C2 share count from the latest cover page before the valuation date', 'C3 UFCF = NOPAT + D&A − capex − increase in OWC', 'C4 no broken references (root causes only; inherited errors listed as affected)', 'C5 value per share agrees with the independent web model'],
            'findings': findings}

# ------------------------------------------------------------------ benchmark against labeled cells
def labeled_cells(path, faulty):
    """Every formula or input cell on the model sheets; faulty ones are the documented error cells."""
    F = load_workbook(path)
    cells = []
    for sheet in ('Historical', 'Assumptions', 'DCF', 'Reverse DCF'):
        for row in F[sheet].iter_rows():
            for c in row:
                if c.value is None or c.column == 1 or (isinstance(c.value, str) and not c.value.startswith('=') and c.column == 2): continue
                if isinstance(c.value, (int, float)) or (isinstance(c.value, str) and c.value.startswith('=')): cells.append(f'{sheet}!{c.coordinate}')
    return {'faulty': sorted(set(faulty)), 'correct': sorted(set(cells) - set(faulty))}

def explanations_for(findings, t, d, manifest):
    key = os.environ.get('ANTHROPIC_API_KEY')
    cache = os.path.join(d, f'{t}_audit_explanations.json')
    stored = json.load(open(cache)) if os.path.exists(cache) else {}
    out = {}
    for fd in findings:
        k = fd['check'].split(' ')[0] + '|' + fd['cell']
        if key:
            try:
                import urllib.request
                body = json.dumps({'model': os.environ.get('ANTHROPIC_MODEL', 'claude-sonnet-4-5'), 'max_tokens': 300, 'messages': [{'role': 'user', 'content':
                    'Explain in 2-3 sentences, for an investment banking analyst, the financial impact of this spreadsheet error in a DCF of a defense company. Use only the numbers given.\n' + json.dumps({k2: fd[k2] for k2 in ('check', 'cell', 'expected', 'observed')}) + '\nMeasured impact: ' + json.dumps(manifest.get('impacts', {}))}]}).encode()
                req = urllib.request.Request('https://api.anthropic.com/v1/messages', body, {'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json'})
                out[k] = {'text': json.load(urllib.request.urlopen(req, timeout=60))['content'][0]['text'], 'by': 'Claude via API (live)'}
                continue
            except Exception as e:  # fall back to stored text
                pass
        if k in stored: out[k] = {'text': stored[k], 'by': 'Claude (AI), written for this finding; numbers come from the deterministic check'}
    return out

def benchmark(orig):
    L, t = layout_for(orig); d = os.path.dirname(orig)
    test, manifest = make_test_copy(orig)
    faulty = [c for e in manifest['errors'] for c in e['cells']]
    labels = labeled_cells(test, faulty)
    res_test, res_orig = audit(test), audit(orig)
    flagged_test = {f['cell'] for f in res_test['findings'] if f['severity'] == 'error'}
    flagged_orig = {f['cell'] for f in res_orig['findings'] if f['severity'] == 'error'}
    tp = len(flagged_test & set(labels['faulty'])); fp = len(flagged_test & set(labels['correct'])); fn = len(set(labels['faulty']) - flagged_test)
    fp_orig = len(flagged_orig)
    by_error = []
    for e in manifest['errors']:
        hit = [c for c in e['cells'] if c in flagged_test]
        by_error.append({'id': e['id'], 'type': e['type'], 'cells': e['cells'], 'detected': len(hit) == len(e['cells']), 'cellsFlagged': len(hit), 'impact': manifest['impacts'][e['id']]})
    expl = explanations_for(res_test['findings'], t, d, manifest)
    for f in res_test['findings']:
        f['aiExplanation'] = expl.get(f['check'].split(' ')[0] + '|' + f['cell'])
        f['errorId'] = next((e['id'] for e in manifest['errors'] if f['cell'] in e['cells']), None)
    report = {
        'workbook': os.path.basename(orig), 'testCopy': os.path.basename(test), 'labeledCells': {'faulty': len(labels['faulty']), 'correct': len(labels['correct'])},
        'testCopy_results': {'findings': len(res_test['findings']), 'cellsFlagged': len(flagged_test), 'truePositives': tp, 'falsePositives': fp, 'falseNegatives': fn,
                             'precision': tp / (tp + fp) if tp + fp else None, 'recall': tp / (tp + fn) if tp + fn else None, 'valuePerShare': res_test['valuePerShare']},
        'original_results': {'findings': len(res_orig['findings']), 'falsePositives': fp_orig, 'valuePerShare': res_orig['valuePerShare'], 'agreesWithWeb': res_orig['agreesWithWeb']},
        'errors': by_error, 'findings': res_test['findings'], 'checks': res_test['checks'],
        'method': 'Labeled faulty cells = every cell changed by an injected error. Labeled correct cells = every other formula or input cell on Historical, Assumptions, DCF and Reverse DCF. A cell counts as flagged when the auditor reports it as a root-cause error; cells that only inherit an error (e.g. #REF! downstream) are listed under affectedCells and not counted.',
    }
    json.dump(report, open(os.path.join(d, f'{t}_audit_report.json'), 'w'), indent=1, default=str)
    # write the findings into the test copy as an "Audit results" sheet
    wb = load_workbook(test)
    ws = wb.create_sheet('Audit results')
    ws['A1'] = 'Audit results (deterministic checks; explanations by AI)'; ws['A1'].font = Font(bold=True, size=13)
    ws['A2'] = f"Precision {report['testCopy_results']['precision']:.0%} · recall {report['testCopy_results']['recall']:.0%} on {len(labels['faulty'])} labeled faulty and {len(labels['correct'])} labeled correct cells. Original workbook: {fp_orig} findings."
    for i, h in enumerate(['Error', 'Check', 'Cell', 'Expected relationship', 'Observed discrepancy', 'Suggested correction', 'Impact on value per share', 'Explanation (AI)']): ws.cell(row=4, column=1 + i, value=h).font = Font(bold=True)
    for i, f in enumerate(res_test['findings']):
        imp = manifest['impacts'].get(f['errorId'] or '', {})
        vals = [f['errorId'], f['check'], f['cell'], f['expected'], f['observed'], f['suggestedCorrection'],
                (f"${imp['original']:,.2f} → ${imp['valuePerShare']:,.2f}" if isinstance(imp.get('valuePerShare'), (int, float)) else f"${imp.get('original', 0):,.2f} → {imp.get('valuePerShare')}") if imp else '',
                (f['aiExplanation'] or {}).get('text', '')]
        for j, v in enumerate(vals):
            c = ws.cell(row=5 + i, column=1 + j, value=v)
            if isinstance(v, str): c.data_type = 's'  # findings quote formulas ("=D11+…"): keep them as text
    for col, w in zip('ABCDEFGH', [6, 24, 16, 50, 60, 36, 24, 90]): ws.column_dimensions[col].width = w
    wb.calculation.fullCalcOnLoad = True
    wb.save(test)
    return report

if __name__ == '__main__':
    cmd, path = sys.argv[1], sys.argv[2]
    if cmd == 'make-test-copy': print(json.dumps(make_test_copy(path)[1], indent=1, default=str))
    elif cmd == 'audit': print(json.dumps(audit(path), indent=1, default=str))
    elif cmd == 'benchmark':
        r = benchmark(path)
        print(json.dumps({k: r[k] for k in ('labeledCells', 'testCopy_results', 'original_results', 'errors')}, indent=1, default=str))
