// HTML for the read-only GitHub Pages site.
// Asset URLs carry a content version so a browser never pairs new HTML with a cached app.js or
// styles.css from an earlier deployment (Pages serves every file with max-age=600).
import { createHash } from 'node:crypto';

const version = (content) => createHash('sha256').update(content).digest('hex').slice(0, 12);

export function staticIndexHtml(html, assets) {
  let out = html.replace('<html lang="en">', '<html lang="en" data-static>');
  if (!out.includes('<html lang="en" data-static>')) throw new Error('index.html has no <html lang="en"> tag');
  for (const [name, attr] of [['styles.css', 'href'], ['app.js', 'src']]) {
    if (assets[name] == null) throw new Error(`Missing asset ${name}`);
    const ref = `${attr}="${name}"`;
    if (!out.includes(ref)) throw new Error(`index.html does not reference ${name}`);
    out = out.replace(ref, `${attr}="${name}?v=${version(assets[name])}"`);
  }
  return out;
}
