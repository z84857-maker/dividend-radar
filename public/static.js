// Read-only website mode: the exported site sets <html data-static="1"> and ships every API answer as a JSON file.
export const STATIC = document.documentElement.dataset.static === '1';
export const REPO = 'https://github.com/z84857-maker/dividend-radar';
export const apiUrl = (u) => (STATIC ? `api${u.slice(4).split('?')[0]}.json` : u);
export const exportUrl = (f) => (STATIC ? `${REPO}/raw/main/exports/${f}` : `/exports/${f}`);
export const READ_ONLY = { error: 'This website is a read-only snapshot. Run the app on your own computer to change settings or refresh data.' };
