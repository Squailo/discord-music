// Collects the backend and its binaries where Tauri picks up bundled resources.
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const out = path.join(root, 'desktop/src-tauri/resources');
fs.rmSync(out, { recursive: true, force: true });
fs.cpSync(path.join(root, 'bot/dist'), path.join(out, 'bot'), { recursive: true });
fs.cpSync(path.join(root, 'vendor'), path.join(out, 'vendor'), { recursive: true });
fs.copyFileSync(path.join(root, 'THIRD-PARTY-NOTICES.md'), path.join(out, 'THIRD-PARTY-NOTICES.md'));
