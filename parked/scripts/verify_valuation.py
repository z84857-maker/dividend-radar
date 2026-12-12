#!/usr/bin/env python3
"""Verify the valuation deliverables before a demo.

  python3 scripts/verify_valuation.py --file exports/LMT_analysis.json --exports exports

1. The web model (the /api/valuation JSON the browser uses) and the Excel workbook (recalculated by LibreOffice)
   agree within displayed rounding on every headline number.
2. Every exported file opens (openpyxl / python-pptx) and converts to PDF in LibreOffice.
3. Every sourced figure links to the filing it came from (URL contains the company CIK and the accession number of the
   fact), and the figure was found next to its line label in that document's text when the dataset was built.
Writes <T>_verification_report.json and .md next to the exports.
"""
import argparse, json, os, shutil, subprocess, sys, tempfile
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from openpyxl import load_workbook
from audit_workbook import values_copy

def soffice_pdf(path):
    out = tempfile.mkdtemp()
    soffice = shutil.which('soffice') or shutil.which('libreoffice') or '/Applications/LibreOffice.app/Contents/MacOS/soffice'
    r = subprocess.run([soffice, '--headless', '--convert-to', 'pdf', '--outdir', out, path], capture_output=True, timeout=180)
    pdf = os.path.join(out, os.path.splitext(os.path.basename(path))[0] + '.pdf')
    return r.returncode == 0 and os.path.exists(pdf) and os.path.getsize(pdf) > 1000

def main():
    ap = argparse.ArgumentParser(); ap.add_argument('--file', required=True); ap.add_argument('--exports', default='exports'); x = ap.parse_args()
    a = json.load(open(x.file)); t = a['subject']['ticker']; d = x.exports
    L = json.load(open(os.path.join(d, f'{t}_workbook_layout.json')))
    wbp = os.path.join(d, f'{t}_valuation_model.xlsx'); V = load_workbook(values_copy(wbp), data_only=True)
    D, A, R, H, Q = V['DCF'], V['Assumptions'], V['Reverse DCF'], V['Historical'], V['Acquisitions']
    b0, dr = L['bridgeTop'], L['dcf']
    rows = []
    def cmp(name, web, xl, tol, unit):
        ok = isinstance(xl, (int, float)) and web is not None and abs(web - xl) <= tol
        rows.append({'item': name, 'web': web, 'excel': xl, 'tolerance': tol, 'unit': unit, 'agree': ok})
    mm = 1e6
    cmp('Value per share', a['dcf']['perShare'], D[f'D{b0 + 9}'].value, 0.005, '$ (shown to cents)')
    cmp('Enterprise value', a['dcf']['ev'] / mm, D[f'D{b0 + 3}'].value, 0.5, '$mm (shown to $1mm)')
    cmp('Equity value', a['dcf']['equity'] / mm, D[f'D{b0 + 7}'].value, 0.5, '$mm')
    cmp('PV of terminal value', a['dcf']['pvTv'] / mm, D[f'D{b0 + 2}'].value, 0.5, '$mm')
    cmp('Terminal value share of EV', a['dcf']['tvShare'], D[f'D{b0 + 12}'].value, 0.005, 'fraction (shown to 1%)')
    cmp('Value vs price', a['dcf']['vsPrice'], D[f'D{b0 + 11}'].value, 0.0005, 'fraction (shown to 0.1%)')
    for i, c in enumerate('DEFGH'):
        y = a['dcf']['years'][i]
        cmp(f'Year {i + 1} revenue', y['revenue'] / mm, D[f'{c}{dr["rev"]}'].value, 0.5, '$mm')
        cmp(f'Year {i + 1} unlevered FCF', y['ufcf'] / mm, D[f'{c}{dr["ufcf"]}'].value, 0.5, '$mm')
        cmp(f'Year {i + 1} discount factor', y['df'], D[f'{c}{dr["df"]}'].value, 0.00005, 'shown to 4 dp')
    cmp('WACC', a['assumptions']['wacc'], A['C29'].value, 0.00005, 'fraction (shown to 0.01%)')
    cmp('Cost of equity', a['wacc']['costOfEquity'], A['C23'].value, 0.00005, 'fraction')
    cmp('Beta (relevered)', a['wacc']['beta'], A['C21'].value, 0.005, 'shown to 2 dp')
    cmp('Pre-tax cost of debt', a['wacc']['preTaxCostOfDebt'], A['C24'].value, 0.00005, 'fraction')
    for r, k in [(11, 'revenueGrowth'), (12, 'ebitMargin'), (13, 'taxRate'), (14, 'daPct'), (15, 'capexPct'), (16, 'owcPct')]:
        cmp(f'History behind {k}', a['assumptions'][k], A[f'E{r}'].value, 0.00005, 'fraction')
    rv = a['reverse']
    cmp('Reverse DCF: implied price at solved growth', a['base']['price'], R['C6'].value, 0.01, '$ (must reproduce the price within one cent)')
    for i, h in enumerate(a['history']):
        cmp(f"Historical UFCF FY{h['end'][:4]}", h['ufcf'] / mm, H[f"{'DEF'[i]}29"].value, 0.5, '$mm')
    T = [x for x in a['acquisition']['targets'] if x['status'] == 'ok']
    for j, tg in enumerate(T):
        col = chr(ord('C') + j)
        labels = {Q[f'B{r}'].value: r for r in range(16, 60) if Q[f'B{r}'].value}
        cmp(f"{tg['ticker']} walk-away per share", tg['walkAway']['ceilingPerShare'], Q[f"{col}{labels['Walk-away price per share ($)']}"].value, 0.005, '$')
        cmp(f"{tg['ticker']} walk-away, half synergies", tg['walkAwayHalf']['ceilingPerShare'], Q[f"{col}{labels['Walk-away per share — half the synergies ($)']}"].value, 0.005, '$')
        cmp(f"{tg['ticker']} proposed price", tg['offerPerShare'], Q[f"{col}{labels['Proposed price: lower of typical premium and half-synergy ceiling ($)']}"].value, 0.005, '$')
        cmp(f"{tg['ticker']} EV / EBITDA", tg['evToEbitda'], Q[f"{col}{labels['EV / EBITDA']}"].value, 0.05, 'shown to 0.1x')
    E = V['Earnings Quality']
    for i, qq in enumerate(a['earningsQuality']['quarters']):
        cmp(f"{qq['label']} operating cash flow (derived)", qq['ocf'] / mm, E[f'H{5 + i}'].value, 0.5, '$mm')

    # files open
    files = []
    for name in [f'{t}_valuation_model.xlsx', f'{t}_valuation_model_TEST_with_errors.xlsx', f'{t}_acquisition_pitch.pptx']:
        p = os.path.join(d, name); ok_open = False; detail = ''
        try:
            if name.endswith('.xlsx'): wb = load_workbook(p); ok_open = True; detail = f'{len(wb.sheetnames)} sheets: ' + ', '.join(wb.sheetnames)
            else:
                from pptx import Presentation
                pr = Presentation(p); ok_open = True
                detail = f'{len(pr.slides)} slides: ' + ' | '.join(s.shapes.title.text if s.shapes.title is not None else '' for s in pr.slides)
        except Exception as e: detail = str(e)
        files.append({'file': name, 'opens': ok_open, 'convertsToPdf': soffice_pdf(p), 'detail': detail})

    # source links
    cik = int(a['subject']['cik']); links = []
    for i in a['sources']:
        if i['status'] != 'ok' or not i.get('source'): continue
        url, accn = i['source'].get('url') or '', i['source']['accn']
        intended = f"/data/{cik}/{accn.replace('-', '')}/" in url
        links.append({'input': f"{i['label']} ({i['period']['label']})", 'url': url, 'accession': accn, 'linksToIntendedFiling': intended, 'verification': (i.get('verification') or {}).get('status'), 'section': (i.get('verification') or {}).get('section')})
    docs = sorted({l['url'] for l in links})
    report = {
        'asOf': a['asOf'], 'priceDate': a['priceDate'], 'ticker': t,
        'agreement': {'checked': len(rows), 'agree': sum(r['agree'] for r in rows), 'rows': rows},
        'files': files,
        'sources': {'figures': len(links), 'linkToIntendedFiling': sum(l['linksToIntendedFiling'] for l in links), 'verifiedInText': sum(l['verification'] == 'verified' for l in links),
                    'numberOnly': [l for l in links if l['verification'] == 'number-only'], 'notFound': [l for l in links if l['verification'] == 'not-found'], 'documents': docs,
                    'note': 'Each document was downloaded from SEC EDGAR when the dataset was built; a figure counts as verified when its value, in the document\'s reporting scale, appears just after its line label.'},
        'lookAhead': a['lookAhead'],
    }
    json.dump(report, open(os.path.join(d, f'{t}_verification_report.json'), 'w'), indent=1, default=str)
    md = [f"# {t} valuation — verification ({a['asOf']})", '',
          f"**Web vs Excel:** {report['agreement']['agree']} of {report['agreement']['checked']} figures agree within displayed rounding.", '',
          '| Item | Web | Excel | Agree |', '|---|---:|---:|:---:|'] + [f"| {r['item']} | {r['web']:,.4f} | {r['excel'] if not isinstance(r['excel'], float) else f'{r['excel']:,.4f}'} | {'yes' if r['agree'] else 'NO'} |" for r in rows] + ['',
          '**Files:**', ''] + [f"- {f['file']}: opens {'yes' if f['opens'] else 'NO'}, converts to PDF {'yes' if f['convertsToPdf'] else 'NO'} — {f['detail']}" for f in files] + ['',
          f"**Sources:** {report['sources']['linkToIntendedFiling']} of {report['sources']['figures']} reported figures link to the filing their value came from; {report['sources']['verifiedInText']} were found next to their line label in that document ({len(docs)} documents).",
          *[f"- Not label-confirmed: {l['input']} — {l['url']}" for l in report['sources']['numberOnly'] + report['sources']['notFound']], '',
          f"**Look-ahead:** latest filing used filed {a['lookAhead']['maxFiled']}; price {a['lookAhead']['priceDate']}; risk-free {a['lookAhead']['riskFreeDate']} — {'nothing after the valuation date' if a['lookAhead']['ok'] else 'DATA AFTER THE VALUATION DATE'}."]
    open(os.path.join(d, f'{t}_verification_report.md'), 'w').write('\n'.join(md))
    print(json.dumps({'agreement': f"{report['agreement']['agree']}/{report['agreement']['checked']}", 'files': [(f['file'], f['opens'], f['convertsToPdf']) for f in files],
                      'sources': {k: report['sources'][k] for k in ('figures', 'linkToIntendedFiling', 'verifiedInText')}}, indent=1))

if __name__ == '__main__':
    main()
