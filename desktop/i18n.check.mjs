// fails when a text used in the interface has no Spanish version
import fs from 'node:fs';
const { ES } = await import('./src/es.ts'); const bad = new Set();
for (const f of ['App.tsx', 'api.ts', 'PlayerBar.tsx', 'ui.tsx', ...fs.readdirSync('src/pages').map((x) => `pages/${x}`)]) for (const m of fs.readFileSync(`src/${f}`, 'utf8').matchAll(/\bt\('((?:[^'\\]|\\.)*)'/g)) if (!ES[m[1].replace(/\\'/g, "'")] && !['Playlists', 'Total', '{0} d {1} h', '{0} h {1} min', '{0} min', 'Client secret'].includes(m[1])) bad.add(m[1]);
if (bad.size) { console.error('No Spanish text for:\n' + [...bad].join('\n')); process.exit(1); }
