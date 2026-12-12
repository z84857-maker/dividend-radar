import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { staticIndexHtml } from '../src/static-site.js';

const source = readFileSync('public/index.html', 'utf8');
const assets = { 'app.js': 'console.log(1)', 'styles.css': 'body{}' };
const refs = (html) => ({
  css: html.match(/<link rel="stylesheet" href="([^"]+)"/)?.[1],
  js: html.match(/<script type="module" src="([^"]+)"/)?.[1],
});

test('static index marks the page read-only', () => {
  assert.match(staticIndexHtml(source, assets), /<html lang="en" data-static>/);
});

// A browser that cached the previous deployment's app.js/styles.css must not pair them with new HTML
// (Safari showed "The string did not match the expected pattern" from the old app parsing a 404 page).
test('static index references assets by content version', () => {
  const { css, js } = refs(staticIndexHtml(source, assets));
  assert.match(css, /^styles\.css\?v=[0-9a-f]{10,}$/);
  assert.match(js, /^app\.js\?v=[0-9a-f]{10,}$/);
});

test('asset versions change only when that asset changes', () => {
  const a = refs(staticIndexHtml(source, assets));
  const b = refs(staticIndexHtml(source, { ...assets, 'app.js': 'console.log(2)' }));
  assert.notEqual(a.js, b.js);
  assert.equal(a.css, b.css);
  assert.deepEqual(refs(staticIndexHtml(source, assets)), a);
});

test('static index fails loudly if an asset reference is missing', () => {
  assert.throws(() => staticIndexHtml(source.replace('src="app.js"', 'src="main.js"'), assets), /app\.js/);
  assert.throws(() => staticIndexHtml(source, { 'app.js': 'x' }), /styles\.css/);
});

const css = readFileSync('public/styles.css', 'utf8');
const rule = (selector) => css.match(new RegExp(`(?:^|\\n)\\s*${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`))?.[1] || '';

test('flag chips wrap inside their card instead of overflowing', () => {
  const flagChip = rule('.flags .chip');
  assert.match(flagChip, /white-space:\s*normal/);
  assert.match(flagChip, /max-width:\s*100%/);
});

test('sticky header leaves room above scrolled-to headings', () => {
  const sticky = css.match(/@media \(min-width: 900px\) \{([^\n]*)\}/)?.[1] || '';
  assert.match(sticky, /position:\s*sticky/);
  assert.match(sticky, /html\s*\{[^}]*scroll-padding-top:\s*calc\(var\(--header-h/);
});

// styles.css loads self-hosted Epilogue from fonts/, so the Pages build must publish that folder.
test('static site publishes the self-hosted fonts the stylesheet loads', () => {
  const builder = readFileSync('scripts/build-website.js', 'utf8');
  for (const [, file] of css.matchAll(/url\("fonts\/([^"]+)"\)/g)) assert.ok(existsSync(`public/fonts/${file}`), file);
  assert.ok(existsSync('public/fonts/OFL.txt'));
  assert.match(builder, /cpSync\(join\('public', 'fonts'\), join\(out, 'fonts'\)/);
});

// Every column of the paid-by-year chart must give its bar the same plot height, or bars stop being
// proportional and a cut year's baseline rises (Codex review of PR #5). Label rows are fixed, never auto.
test('annual chart columns share fixed label rows so bars keep one baseline and scale', () => {
  const col = rule('.annual .col');
  assert.match(col, /grid-template-rows:\s*var\(--chart-val\)\s+minmax\(0,\s*1fr\)\s+var\(--chart-yr\)/);
  assert.doesNotMatch(col, /\bauto\b/);
  assert.match(rule('.annual .cols.has-cut'), /--chart-yr:/);
});
