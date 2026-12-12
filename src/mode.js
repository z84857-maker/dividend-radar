// Which data mode the app runs in, and whether live mode is correctly configured.
// DATA_MODE=live without SEC_USER_AGENT is a configuration error — the app never silently falls back to demo.
export const mode = () => (process.env.DATA_MODE === 'live' ? 'live' : 'demo');
export function configError() {
  if (mode() !== 'live') return null;
  const missing = [];
  if (!process.env.SEC_USER_AGENT || !/@/.test(process.env.SEC_USER_AGENT)) missing.push('SEC_USER_AGENT (your name and contact email, required by SEC EDGAR)');
  return missing.length ? `Live mode is requested (DATA_MODE=live) but ${missing.join(' and ')} is not set. Add it to config/settings.env or .env and restart. No live rankings are produced until this is fixed.` : null;
}
export const priceSource = () => (process.env.FMP_API_KEY ? 'FMP, with Nasdaq.com and Yahoo fallbacks' : 'Nasdaq.com and Yahoo (unofficial)');
export const DATA_VERSION = 13; // bump when data parsing changes → server re-fetches on start
