// Downloads the third-party binaries that get bundled, from their official releases, verifying SHA-256.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const vendor = path.join(root, 'vendor');
const NODE = 'v26.13.0';
const YTDLP = '2026.12.12';
fs.mkdirSync(vendor, { recursive: true });

async function get(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return Buffer.from(await r.arrayBuffer());
}
function findSum(text, name) {
  const line = text.split('\n').find((l) => l.trim().split(/\s+\*?/)[1] === name);
  if (!line) throw new Error(`no checksum published for ${name}`);
  return line.trim().split(/\s+/)[0];
}
async function verified(url, sumsUrl, name) {
  const [data, sums] = await Promise.all([get(url), get(sumsUrl)]);
  const want = findSum(sums.toString(), name);
  const got = createHash('sha256').update(data).digest('hex');
  if (want !== got) throw new Error(`checksum mismatch for ${name}`);
  console.log(`ok ${name} ${(data.length / 1e6).toFixed(1)} MB sha256=${got}`);
  return data;
}

const nodeBase = `https://nodejs.org/dist/${NODE}`;
fs.writeFileSync(path.join(vendor, 'node.exe'), await verified(`${nodeBase}/win-x64/node.exe`, `${nodeBase}/SHASUMS256.txt`, 'win-x64/node.exe'));
fs.writeFileSync(path.join(vendor, 'LICENSE.node.txt'), await get(`https://raw.githubusercontent.com/nodejs/node/${NODE}/LICENSE`));

const ytBase = `https://github.com/yt-dlp/yt-dlp/releases/download/${YTDLP}`;
fs.writeFileSync(path.join(vendor, 'yt-dlp.exe'), await verified(`${ytBase}/yt-dlp.exe`, `${ytBase}/SHA2-256SUMS`, 'yt-dlp.exe'));
fs.writeFileSync(path.join(vendor, 'LICENSE.yt-dlp.txt'), await get(`https://raw.githubusercontent.com/yt-dlp/yt-dlp/${YTDLP}/LICENSE`));
