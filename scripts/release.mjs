// Full release: check, test, bundle and package. Result: release/DiscordMusic-Setup.exe
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
// makensis and link.exe cannot open paths over 260 characters.
if (root.length > 110) throw new Error(`Move the project to a shorter path first (now ${root.length} characters).`);
const run = (cmd, cwd) => { console.log(`> ${cmd}`); execSync(cmd, { cwd: path.join(root, cwd), stdio: 'inherit' }); };
if (!fs.existsSync(path.join(root, 'vendor/yt-dlp.exe'))) run('node scripts/fetch-vendor.mjs', '.');
for (const d of ['bot', 'desktop']) if (!fs.existsSync(path.join(root, d, 'node_modules'))) run('npm ci', d);
run('npm run check && npm test && npm run build', 'bot');
run('node scripts/stage.mjs', '.');
run('npx tauri build', 'desktop');
const target = process.env.CARGO_TARGET_DIR ?? path.join(root, 'desktop/src-tauri/target');
const { version } = JSON.parse(fs.readFileSync(path.join(root, 'desktop/src-tauri/tauri.conf.json'), 'utf8'));
fs.mkdirSync(path.join(root, 'release'), { recursive: true });
const out = path.join(root, 'release/DiscordMusic-Setup.exe');
fs.copyFileSync(path.join(target, `release/bundle/nsis/DiscordMusic_${version}_x64-setup.exe`), out);
console.log(`${out} ${(fs.statSync(out).size / 1e6).toFixed(0)} MB`);
